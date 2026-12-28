import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function defaultProbeCachePath(uuid = 'window-nativizer@everyx.github.io') {
    return GLib.build_filenamev([GLib.get_user_cache_dir(), uuid, 'corner-probe.json']);
}

export function loadProbeCache(path, cancellable = null) {
    if (!path)
        return Promise.resolve(new Set());
    return new Promise(resolve => {
        try {
            Gio.File.new_for_path(path).load_contents_async(cancellable, (file, res) => {
                try {
                    const [, bytes] = file.load_contents_finish(res);
                    const parsed = JSON.parse(new TextDecoder().decode(bytes));
                    if (!Array.isArray(parsed)) {
                        resolve(new Set());
                        return;
                    }
                    const kinds = new Set();
                    for (const key of parsed) {
                        if (typeof key === 'string')
                            kinds.add(key);
                    }
                    resolve(kinds);
                } catch {
                    resolve(new Set());
                }
            });
        } catch {
            resolve(new Set());
        }
    });
}

export function saveProbeCache(path, kinds) {
    if (!path || !(kinds instanceof Set))
        return;
    try {
        const dir = GLib.path_get_dirname(path);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(path, JSON.stringify([...kinds]));
    } catch {
        // Non-fatal: cache persistence is best-effort.
    }
}
