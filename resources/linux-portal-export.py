#!/usr/bin/env python3
"""Make dragged files openable by sandboxed (Flatpak) apps.

A Flatpak app without filesystem access, such as Telegram, cannot open the
host path that a dropped file:// URI names, so it reads "an empty file".
Such apps get files through the document portal, which is the same channel
their own file chooser uses. This script exports the dragged files through
that portal for the given apps and prints the paths the drag should carry.
Portal paths (/run/user/<uid>/doc/<id>/<name>) open on the host as well.

  linux-portal-export.py <app-id[,app-id...]> <path>...
  -> {"paths": [...]}   (the originals when no app needs the portal)
"""
import json
import os
import sys

REUSE, AS_NEEDED, EXPORT_DIR = 1, 4, 8
NAME = 'org.freedesktop.portal.Documents'
OBJECT = '/org/freedesktop/portal/documents'


def export(paths, app_ids):
    import gi

    gi.require_version('Gio', '2.0')
    from gi.repository import Gio, GLib

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    version = bus.call_sync(
        NAME, OBJECT, 'org.freedesktop.DBus.Properties', 'Get',
        GLib.Variant('(ss)', (NAME, 'version')), GLib.VariantType('(v)'),
        Gio.DBusCallFlags.NONE, 2000, None,
    ).unpack()[0]

    def add(indexes, flags, app_id):
        fds = Gio.UnixFDList.new()
        for i in indexes:
            fd = os.open(paths[i], os.O_PATH | os.O_CLOEXEC)
            try:
                fds.append(fd)  # the list keeps its own duplicate
            finally:
                os.close(fd)
        reply, _out = bus.call_with_unix_fd_list_sync(
            NAME, OBJECT, NAME, 'AddFull',
            GLib.Variant('(ahusas)', (list(range(len(indexes))), flags, app_id, ['read'])),
            GLib.VariantType('(asa{sv})'), Gio.DBusCallFlags.NONE, 5000, fds, None,
        )
        ids, extra = reply.unpack()
        mount = bytes(extra.get('mountpoint', b'')).rstrip(b'\x00').decode()
        return ids, mount or '/run/user/%d/doc' % os.getuid()

    groups = {}
    for i, path in enumerate(paths):
        is_dir = os.path.isdir(path)
        if is_dir and version < 4:
            continue  # this portal cannot export folders: keep the original
        groups.setdefault(is_dir, []).append(i)

    result = list(paths)
    for is_dir, indexes in groups.items():
        dir_flag = EXPORT_DIR if is_dir else 0
        # '' from an as-needed add: that app already sees the original.
        needed = any(
            any(add(indexes, REUSE | AS_NEEDED | dir_flag, app)[0]) for app in app_ids
        )
        if not needed:
            continue
        # The URI must open for every app, so every app gets the portal copy.
        for app in app_ids:
            ids, mount = add(indexes, REUSE | dir_flag, app)
        for i, doc_id in zip(indexes, ids):
            if doc_id:
                result[i] = os.path.join(mount, doc_id, os.path.basename(paths[i]))
    return result


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        sys.exit(1)
    app_ids = [a for a in args[0].split(',') if a]
    paths = [os.path.abspath(p) for p in args[1:] if os.path.exists(p)]
    try:
        out = export(paths, app_ids) if app_ids and paths else paths
    except Exception:  # noqa: BLE001 - no portal / D-Bus trouble: originals
        out = paths
    json.dump({'paths': out}, sys.stdout)


if __name__ == '__main__':
    main()
