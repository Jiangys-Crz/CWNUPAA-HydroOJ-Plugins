import { readFile } from 'node:fs/promises';
import { Context, db, Handler, NotFoundError, param, PERM, PRIV, requireSudo, SystemModel, Types } from 'hydrooj';
import {
    indexSchools, maxArchiveSize, mergeSchools, readSchoolZip, School, SchoolBatch, SchoolInputError, schoolKey,
} from './school-import';

declare module 'hydrooj/src/service/db' {
    interface Collections {
        'domjudge.schoolLibrary': { _id: string; revision: number; schools: School[] };
        'domjudge.schoolImages': { _id: string; data: Buffer };
    }
}

const templateKey = 'domjudgeUi.schoolLogoTemplate';
const libraryId = 'schools';
const mimeTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };

export function schoolLogoTemplate(): string {
    return SystemModel.get(templateKey) || '';
}

export async function getSchools(): Promise<School[]> {
    return (await db.collection('domjudge.schoolLibrary').findOne({ _id: libraryId }))?.schools || [];
}

// Scoreboard refreshes only fetch the directory when an import changes its revision.
let lookup = { revision: -1, names: new Map<string, School>() };
export async function sharedSchoolIndex() {
    const cached = lookup;
    const changed = await db.collection('domjudge.schoolLibrary').findOne({ _id: libraryId, revision: { $ne: cached.revision } });
    if (!changed) return cached.names;
    lookup = { revision: changed.revision, names: indexSchools(changed.schools) };
    return lookup.names;
}

export async function importSchools(batch: SchoolBatch) {
    const library = db.collection('domjudge.schoolLibrary');
    await library.updateOne({ _id: libraryId }, { $setOnInsert: { revision: 0, schools: [] } }, { upsert: true });
    let stored = false;
    for (;;) {
        const current = (await library.findOne({ _id: libraryId }))!;
        const { entries, counts } = mergeSchools(current.schools, batch.schools);
        if (!counts.added && !counts.updated) return counts;
        if (!stored) {
            // Publish the directory only after all immutable image bytes are available.
            await db.collection('domjudge.schoolImages').bulkWrite([...batch.images].map(([_id, data]) => ({
                updateOne: { filter: { _id }, update: { $setOnInsert: { data } }, upsert: true },
            })));
            stored = true;
        }
        const saved = await library.updateOne({ _id: libraryId, revision: current.revision },
            { $set: { schools: entries }, $inc: { revision: 1 } });
        if (saved.modifiedCount) return counts;
        // Another admin imported first. Recheck aliases and merge against their version.
    }
}

class SchoolLibraryHandler extends Handler {
    private async display(error?: string) {
        const q = String(this.request.query.q || '').trim();
        const directory = await getSchools();
        const key = schoolKey(q);
        const matches = directory.filter((s) => [s.name, ...s.aliases].some((name) => schoolKey(name).includes(key)))
            .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
        const pages = Math.max(1, Math.ceil(matches.length / 50));
        const page = Math.min(pages, Math.max(1, Math.trunc(Number(this.request.query.page)) || 1));
        const { added, updated, unchanged, saved } = this.request.query;
        this.response.template = 'domjudge/school_library.html';
        this.response.body = {
            q, page, pages, total: directory.length, schools: matches.slice((page - 1) * 50, page * 50),
            logoTemplate: schoolLogoTemplate(), error, saved: !error && saved === '1',
            counts: !error && [added, updated, unchanged].every((v) => /^\d+$/.test(String(v))) && { added, updated, unchanged },
        };
    }

    @requireSudo
    async get() {
        await this.display();
    }

    @requireSudo
    async postImport() {
        try {
            const file = this.request.files.file;
            if (!file) throw new SchoolInputError('Choose a ZIP file.');
            if (file.size > maxArchiveSize) throw new SchoolInputError('ZIP limit: 64 MiB, 2,000 files, 2 MiB per file.');
            const counts = await importSchools(await readSchoolZip(await readFile(file.filepath)));
            this.response.body = counts;
            this.response.redirect = this.url('domjudge_schools', { query: counts });
        } catch (e) {
            if (!(e instanceof SchoolInputError)) throw e;
            this.response.status = 400;
            const message = this.translate(e.message).format(...e.values);
            if (this.request.json) this.response.body = { error: message };
            else await this.display(message);
        }
    }

    @requireSudo
    async postTemplate() {
        const template = String(this.request.body.logoTemplate || '').trim();
        if (template) {
            let url: URL | undefined;
            try { url = new URL(template); } catch { /* Show the field error in the library. */ }
            if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
                || /[{}]/.test(url.host) || !template.includes('{school}')) {
                this.response.status = 400;
                await this.display(this.translate('Use an HTTP(S) image URL containing {school}.'));
                this.response.body.logoTemplate = template;
                return;
            }
        }
        await SystemModel.set(templateKey, template);
        this.response.redirect = this.url('domjudge_schools', { query: { saved: 1 } });
    }
}

class SchoolLogoHandler extends Handler {
    noCheckPermView = true;
    notUsage = true;

    @param('asset', Types.String)
    async get(domainId: string, asset: string) {
        const match = /^([a-f0-9]{64})\.(png|jpg|webp|gif|svg)$/.exec(asset);
        if (!match) throw new NotFoundError();
        const image = await db.collection('domjudge.schoolImages').findOne({ _id: asset }, { promoteBuffers: true });
        if (!image) throw new NotFoundError();
        this.response.body = image.data;
        this.response.type = mimeTypes[match[2] as keyof typeof mimeTypes];
        this.response.addHeader('Cache-Control', 'public, max-age=31536000, immutable');
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        if (match[2] === 'svg') this.response.addHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    }
}

export function registerSchools(ctx: Context) {
    ctx.Route('domjudge_schools', '/manage/setting/domjudge-schools', SchoolLibraryHandler, PRIV.PRIV_EDIT_SYSTEM);
    ctx.Route('domjudge_school_logo', '/domjudge-ui/school-logos/:asset', SchoolLogoHandler);
    ctx.Route('domjudge_contest_school_logo', '/contest/:tid/domjudge-ui/school-logos/:asset', SchoolLogoHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/after/SystemSetting#get', (handler: Handler) => {
        if (handler.response.template === 'manage_setting.html' && !handler.request.json) {
            handler.response.template = 'domjudge/system_settings.html';
        }
    });
}
