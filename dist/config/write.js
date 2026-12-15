import fs from 'node:fs';
import path from 'node:path';
import { isMap, isScalar } from 'yaml';
import { parseYamlDocument } from './yaml.js';
/**
 * Set keys in a YAML config file through the yaml Document API, so its comments, order and other keys stay as they
 * are. The file is written atomically: a temp file next to it, then a rename (through a symlink to its target).
 * Throws, naming the file, when it does not parse or a parent of a key is not a map; nothing is written then.
 */
export function setConfigKeys(file, entries) {
    const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
    const text = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    const { doc } = parseYamlDocument(text);
    if (doc.errors.length > 0)
        throw new Error(`${file} is not valid YAML; fix it and run this again`);
    if (doc.contents === null || (isScalar(doc.contents) && doc.contents.value === null))
        doc.contents = doc.createNode({});
    if (!isMap(doc.contents))
        throw new Error(`${file} does not hold a map of settings; fix it and run this again`);
    for (const [keys, value] of entries) {
        for (let i = 1; i < keys.length; i++) {
            const parent = keys.slice(0, i);
            const node = doc.getIn(parent, true);
            if (node === undefined || (isScalar(node) && node.value === null))
                doc.setIn(parent, doc.createNode({}));
            else if (!isMap(node))
                throw new Error(`${file} has a ${parent.join('.')} that is not a map; fix it and run this again`);
        }
        doc.setIn(keys, value);
    }
    const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
    try {
        fs.writeFileSync(tmp, String(doc), { mode });
        fs.renameSync(tmp, target);
    }
    catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
    }
}
