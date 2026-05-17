/**
 * BackupManager: generic file/directory backup utility.
 *
 * Provides two backup modes:
 *   - `backupFile(src, category, tag, maxKeep)` — copy a single file
 *   - `backupDirectory(src, category, tag, maxKeep)` — copy an entire directory
 *
 * All backups land under `<backupRoot>/<category>/` with timestamped names.
 * After each backup, entries beyond `maxKeep` are automatically pruned
 * (oldest first, by lexicographic order on the timestamp-embedded name).
 */
export declare class BackupManager {
    private backupRoot;
    /**
     * @param backupRoot - Absolute path to the root backup directory
     *                     (e.g. `<dataDir>/.backup`).
     */
    constructor(backupRoot: string);
    /**
     * Backup a single file.
     *
     * Destination: `<backupRoot>/<category>/<category>_<timestamp>_<tag>.<ext>`
     *
     * @param srcFile   - Absolute path to the source file
     * @param category  - Logical grouping (e.g. "persona")
     * @param tag       - Additional identifier (e.g. "offset42")
     * @param maxKeep   - Max backup files to retain in this category (0 = unlimited)
     */
    backupFile(srcFile: string, category: string, tag: string, maxKeep: number): Promise<void>;
    /**
     * Backup an entire directory (shallow copy of all files).
     *
     * Destination: `<backupRoot>/<category>/<category>_<timestamp>_<tag>/`
     *
     * @param srcDir    - Absolute path to the source directory
     * @param category  - Logical grouping (e.g. "scene_blocks")
     * @param tag       - Additional identifier (e.g. "offset42")
     * @param maxKeep   - Max backup directories to retain in this category (0 = unlimited)
     */
    backupDirectory(srcDir: string, category: string, tag: string, maxKeep: number): Promise<void>;
}
//# sourceMappingURL=backup.d.ts.map