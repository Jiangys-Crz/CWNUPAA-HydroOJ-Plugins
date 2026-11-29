import { ProblemDoc, StorageModel, streamToBuffer, Zip } from 'hydrooj';

export type Sample<T = string> = { input: T; output: T };
export interface SampleTarget { zip: Zip.ZipWriter<Uint8Array>; prefix: string }

// Discovery and download use the same pairs. The Problemset page only needs
// their presence, so it never opens loose input/output files.
export async function collectPairs<T>(
    pairs: Sample<T>[], target: SampleTarget | undefined, read: (item: T) => Uint8Array | Promise<Uint8Array>,
) {
    if (target) {
        for (const [i, pair] of pairs.entries()) {
            const stem = target.prefix + (i + 1);
            await target.zip.add(stem + '.in', new Zip.Uint8ArrayReader(await read(pair.input)));
            await target.zip.add(stem + '.ans', new Zip.Uint8ArrayReader(await read(pair.output)));
        }
    }
    return !!pairs.length;
}

const naturalOrder = new Intl.Collator('en', { numeric: true });

function pairedFiles<T>(files: Map<string, T>): Sample<T>[] {
    const pairs: Sample<T>[] = [];
    for (const name of [...files.keys()].sort(naturalOrder.compare)) {
        const base = name.split('/').pop()!;
        const stem = /\.in$/i.test(base) ? name.slice(0, -3) : name;
        if (stem === name && !/^(?:(?:example|sample)[._ -]?)?\d+$/i.test(base)) continue;
        const output = [stem + '.ans', stem + '.out', stem + '.a'].find((key) => files.has(key));
        if (output) pairs.push({ input: files.get(name)!, output: files.get(output)! });
    }
    return pairs;
}

const archiveLimit = 64 * 1024 * 1024;
// Store only availability. An edited attachment has a different storage etag.
const archiveAvailability = new Map<string, boolean>();

async function archiveSamples(path: string, etag: string, target?: SampleTarget) {
    const key = path + '\0' + etag;
    if (!target && etag && archiveAvailability.has(key)) return archiveAvailability.get(key)!;
    const contents: Sample<Uint8Array>[] = [];
    let reader: Zip.ZipReader<Uint8Array> | undefined;
    let available: boolean;
    try {
        const bytes = await streamToBuffer(await StorageModel.get(path), archiveLimit);
        reader = new Zip.ZipReader(new Zip.Uint8ArrayReader(bytes));
        const files = new Map<string, Zip.FileEntry>();
        let count = 0;
        for await (const entry of reader.getEntriesGenerator()) {
            if (++count > 2048) return false;
            if (entry.directory || entry.encrypted) continue;
            const parts = entry.filename.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase().split('/');
            if (parts.some((s) => !s || s.startsWith('.') || s === '__macosx')) continue;
            if (parts.length > 1 && !/^(?:samples?|examples?)$/.test(parts[parts.length - 2])) continue;
            const name = parts.join('/');
            if (files.has(name)) return false;
            files.set(name, entry);
        }
        const pairs = pairedFiles(files);
        const size = pairs.reduce((sum, pair) => sum + pair.input.uncompressedSize + pair.output.uncompressedSize, 0);
        if (size > archiveLimit) return false;
        available = !!pairs.length;
        if (target) {
            // Validate the complete archive before adding any pair to the response.
            for (const pair of pairs) {
                const input = await pair.input.getData(new Zip.Uint8ArrayWriter(), { checkSignature: true });
                const output = await pair.output.getData(new Zip.Uint8ArrayWriter(), { checkSignature: true });
                contents.push({ input, output });
            }
        }
    } catch {
        // A malformed optional sample ZIP must not hide the problem statement.
        archiveAvailability.delete(key);
        return false;
    } finally {
        await reader?.close();
    }
    if (etag) {
        if (archiveAvailability.size >= 256) archiveAvailability.delete(archiveAvailability.keys().next().value!);
        archiveAvailability.set(key, available);
    }
    return target ? collectPairs(contents, target, (bytes) => bytes) : available;
}

export async function attachmentSamples(problem: ProblemDoc, target?: SampleTarget) {
    const files = (problem.additional_file || []).filter((file) => !/[/\\\0]/.test(file.name));
    const path = `problem/${problem.domainId}/${problem.docId}/additional_file/`;
    const pairs = pairedFiles(new Map(files.map((file) => [file.name.toLowerCase(), file.name])));
    if (pairs.length) return collectPairs(pairs, target, async (name) => streamToBuffer(await StorageModel.get(path + name)));
    for (const file of files) {
        if (file.size <= archiveLimit && /(?:^|[._ -])(?:samples?|examples?|样例)\.zip$/i.test(file.name)
            && await archiveSamples(path + file.name, file.etag, target)) return true;
    }
    return false;
}
