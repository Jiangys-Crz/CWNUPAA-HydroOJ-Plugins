import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { parse } from 'csv-parse/sync';
import { Zip } from 'hydrooj';
import { imageSize } from 'image-size';

export interface School { name: string; aliases: string[]; asset: string }
type ImportedSchool = Omit<School, 'aliases'> & { aliases?: string[] };
export interface SchoolBatch { schools: ImportedSchool[]; images: Map<string, Buffer> }

export const maxArchiveSize = 64 * 1024 * 1024;
const maxFileSize = 2 * 1024 * 1024;
const imageExtension = /\.(png|jpe?g|webp|gif|svg)$/i;

export class SchoolInputError extends Error {
    constructor(message: string, public readonly values: string[] = []) { super(message); }
}

export function schoolKey(name: string) {
    return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function schoolName(value: string) {
    const name = value.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f]/u.test(name)) {
        throw new SchoolInputError('Invalid school name or alias "{0}".', [name]);
    }
    return name;
}

function archivePath(filename: string) {
    const path = filename.normalize('NFC').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    if (!path || /(^\/|^[A-Za-z]:|[\u0000-\u001f])/.test(path) || path.split('/').includes('..')) {
        throw new SchoolInputError('Invalid path in the ZIP: {0}', [filename]);
    }
    return posix.normalize(path);
}

async function readEntry(entry: Zip.FileEntry) {
    const chunks: Buffer[] = [];
    let length = 0;
    await entry.getData(new WritableStream<Uint8Array>({
        write(chunk) {
            length += chunk.byteLength;
            if (length > entry.uncompressedSize || length > maxFileSize) throw new SchoolInputError('Invalid file size: {0}', [entry.filename]);
            chunks.push(Buffer.from(chunk));
        },
    }), { checkSignature: true });
    if (length !== entry.uncompressedSize) throw new SchoolInputError('Invalid file size: {0}', [entry.filename]);
    return Buffer.concat(chunks, length);
}

interface Mapping { name: string; aliases?: string[] }

function readManifest(bytes: Buffer, manifestPath: string) {
    let rows: string[][];
    try {
        rows = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), {
            bom: true, trim: true, skip_empty_lines: true, max_record_size: 8192,
        });
    } catch (e) {
        throw new SchoolInputError('Invalid UTF-8 CSV: {0}', [(e as Error).message]);
    }
    const header = rows.shift()?.map((value) => value.toLowerCase());
    if (!header || !['school,filename', 'school,filename,aliases'].includes(header.join(','))) {
        throw new SchoolInputError('The CSV header must be school,filename or school,filename,aliases.');
    }
    const files = new Map<string, Mapping>();
    for (const [school, filename, aliases] of rows) {
        const path = posix.join(posix.dirname(manifestPath), archivePath(filename));
        if (files.has(path)) throw new SchoolInputError('Duplicate image in schools.csv: {0}', [filename]);
        files.set(path, {
            name: schoolName(school),
            aliases: aliases === undefined ? undefined : aliases.split('|').map((v) => v.trim()).filter(Boolean).map(schoolName),
        });
    }
    return files;
}

export function logoAsset(filename: string, bytes: Buffer) {
    const ext = imageExtension.exec(filename)?.[1].toLowerCase().replace('jpeg', 'jpg');
    try {
        const { type, width, height } = imageSize(bytes);
        if (!ext || type !== ext || !width || !height) throw new Error();
    } catch {
        throw new SchoolInputError('Image format or dimensions do not match the filename: {0}', [filename]);
    }
    return createHash('sha256').update(bytes).digest('hex') + '.' + ext;
}

export async function readSchoolZip(bytes: Uint8Array): Promise<SchoolBatch> {
    if (bytes.length > maxArchiveSize) throw new SchoolInputError('ZIP limit: 64 MiB, 2,000 files, 2 MiB per file.');
    const zip = new Zip.ZipReader(new Zip.Uint8ArrayReader(bytes), { filenameEncoding: 'gb18030',
        // Some ZIP writers store UTF-8 without the language flag, older Windows tools use GBK.
        decodeText(raw, encoding, type) {
            if (type !== 'filename' || encoding !== 'gb18030') return undefined;
            try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return undefined; }
        },
    });
    try {
        const files = new Map<string, Zip.FileEntry>();
        let manifest: string | undefined;
        let totalSize = 0;
        for await (const entry of zip.getEntriesGenerator()) {
            if (entry.directory) continue;
            const path = archivePath(entry.filename);
            if (path.split('/').some((part) => part.startsWith('.') || part === '__MACOSX')
                || /^(thumbs\.db|desktop\.ini)$/i.test(posix.basename(path))) continue;
            totalSize += entry.uncompressedSize;
            if (files.size >= 2000 || totalSize > maxArchiveSize || entry.uncompressedSize > maxFileSize) {
                throw new SchoolInputError('ZIP limit: 64 MiB, 2,000 files, 2 MiB per file.');
            }
            if (files.has(path)) throw new SchoolInputError('Duplicate ZIP filename: {0}', [path]);
            if (posix.basename(path).toLowerCase() === 'schools.csv') {
                if (manifest) throw new SchoolInputError('Include only one schools.csv in the ZIP.');
                manifest = path;
            } else if (!imageExtension.test(path)) {
                throw new SchoolInputError('Unsupported file in ZIP: {0}', [path]);
            }
            files.set(path, entry);
        }
        const mapping = manifest ? readManifest(await readEntry(files.get(manifest)!), manifest) : new Map<string, Mapping>();
        if (manifest) files.delete(manifest);
        for (const path of mapping.keys()) {
            if (!files.has(path)) throw new SchoolInputError('Image listed in schools.csv is missing: {0}', [path]);
        }
        if (!files.size) throw new SchoolInputError('Include at least one school logo in the ZIP.');
        const batch: SchoolBatch = { schools: [], images: new Map() };
        for (const [path, entry] of files) {
            const fields = mapping.get(path) || { name: schoolName(posix.parse(path).name) };
            const data = await readEntry(entry);
            const asset = logoAsset(path, data);
            batch.schools.push({ ...fields, asset });
            batch.images.set(asset, data);
        }
        return batch;
    } catch (e) {
        if (e instanceof SchoolInputError) throw e;
        throw new SchoolInputError('Could not read ZIP: {0}', [(e as Error).message]);
    } finally {
        await zip.close();
    }
}

export function indexSchools(schools: School[]) {
    const byName = new Map<string, School>();
    for (const school of schools) {
        for (const name of [school.name, ...school.aliases]) {
            const key = schoolKey(name);
            const other = byName.get(key);
            if (other && other !== school) {
                throw new SchoolInputError('The name "{0}" matches both "{1}" and "{2}".', [name, other.name, school.name]);
            }
            byName.set(key, school);
        }
    }
    return byName;
}

export function mergeSchools(previous: School[], incoming: ImportedSchool[]) {
    const schools = new Map(previous.map((school) => [schoolKey(school.name), school]));
    const seen = new Set<string>();
    const counts = { added: 0, updated: 0, unchanged: 0 };
    for (const entry of incoming) {
        const key = schoolKey(entry.name);
        if (seen.has(key)) throw new SchoolInputError('More than one image is assigned to "{0}".', [entry.name]);
        seen.add(key);
        const old = schools.get(key);
        const aliases = new Map((entry.aliases ?? old?.aliases ?? []).map((alias) => [schoolKey(alias), alias]));
        aliases.delete(key);
        const school: School = { name: entry.name, asset: entry.asset, aliases: [...aliases.values()].sort() };
        if (!old) counts.added++;
        else if (old.asset !== school.asset || old.name !== school.name || JSON.stringify(old.aliases) !== JSON.stringify(school.aliases)) counts.updated++;
        else counts.unchanged++;
        schools.set(key, school);
    }
    const entries = [...schools.values()];
    indexSchools(entries);
    return { entries, counts };
}
