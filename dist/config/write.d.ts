/**
 * Set keys in a YAML config file through the yaml Document API, so its comments, order and other keys stay as they
 * are. The file is written atomically: a temp file next to it, then a rename (through a symlink to its target).
 * Throws, naming the file, when it does not parse or a parent of a key is not a map; nothing is written then.
 */
export declare function setConfigKeys(file: string, entries: Array<[string[], unknown]>): void;
