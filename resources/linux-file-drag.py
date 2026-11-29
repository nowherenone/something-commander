#!/usr/bin/env python3
"""Drag local files out of Something Commander on Linux.

Electron's startDrag only offers a text/uri-list with no CRLF terminator and
no file bytes. Targets that follow the file handle (XdndDirectSave0 or
application/octet-stream) then write a 0-byte file and report that the file
is empty. This source offers the same set Nemo does, plus the bytes.

Sandboxed targets (Flatpak apps such as Telegram without filesystem access)
cannot see the host path a URI names, so they too read "an empty file". When
the drop target belongs to one, the files are exported through the document
portal for that app alone and the URIs point at the portal copies.
"""
import ctypes
import ctypes.util
import json
import os
import re
import shutil
import sys
import time
import urllib.parse

# Inline file bytes above this size make the drag selection huge. Those files
# travel by URI and, for a single file, by XdndDirectSave0.
OCTET_LIMIT = 8 * 1024 * 1024


def existing(paths):
    out = []
    for raw in paths:
        path = os.path.abspath(raw)
        if os.path.exists(path):
            out.append(path)
    return out


def payloads(paths):
    uris = ['file://' + urllib.parse.quote(p) for p in paths]
    uri_list = ''.join(u + '\r\n' for u in uris)
    plain = '\n'.join(paths)
    gnome = 'copy\n' + '\n'.join(uris) + '\n'
    octet = None
    if len(paths) == 1 and os.path.isfile(paths[0]):
        size = os.path.getsize(paths[0])
        if size <= OCTET_LIMIT:
            with open(paths[0], 'rb') as handle:
                octet = handle.read()
    return {
        'uris': uris,
        'uri_list': uri_list,
        'plain': plain,
        'gnome': gnome,
        'octet': octet,
        'direct_save': len(paths) == 1 and os.path.isfile(paths[0]),
    }


def app_from_flatpak_info(text):
    section = None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith('['):
            section = line
        elif section == '[Application]' and line.startswith('name='):
            return line[len('name='):].strip() or None
    return None


def app_from_cgroup(text):
    match = re.search(r'app-flatpak-([A-Za-z0-9_.\-]+?)-\d+\.scope', text)
    return match.group(1) if match else None


def sandbox_app(pid):
    """Flatpak app id of a host process, or None when it is not sandboxed."""
    if not pid:
        return None
    try:
        with open('/proc/%d/root/.flatpak-info' % pid) as handle:
            found = app_from_flatpak_info(handle.read())
            if found:
                return found
    except OSError:
        pass
    try:
        with open('/proc/%d/cgroup' % pid) as handle:
            return app_from_cgroup(handle.read())
    except OSError:
        return None


def window_pid(display, xid):
    """Host PID of the X client owning a window (XRes knows it even for a
    sandboxed client, whose own _NET_WM_PID is a namespace PID)."""

    class Spec(ctypes.Structure):
        _fields_ = [('client', ctypes.c_ulong), ('mask', ctypes.c_uint)]

    class Value(ctypes.Structure):
        _fields_ = [('spec', Spec), ('length', ctypes.c_long), ('value', ctypes.c_void_p)]

    try:
        xres = ctypes.CDLL(ctypes.util.find_library('XRes') or 'libXRes.so.1')
    except OSError:
        return None
    xres.XResQueryClientIds.argtypes = [
        ctypes.c_void_p,
        ctypes.c_long,
        ctypes.POINTER(Spec),
        ctypes.POINTER(ctypes.c_long),
        ctypes.POINTER(ctypes.POINTER(Value)),
    ]
    pid_mask = 2  # XRES_CLIENT_ID_PID_MASK
    spec = Spec(xid, pid_mask)
    count = ctypes.c_long()
    values = ctypes.POINTER(Value)()
    if xres.XResQueryClientIds(display, 1, ctypes.byref(spec), ctypes.byref(count), ctypes.byref(values)) != 0:
        return None
    for i in range(count.value):
        value = values[i]
        if value.spec.mask == pid_mask and value.length == 4 and value.value:
            return ctypes.cast(value.value, ctypes.POINTER(ctypes.c_uint32))[0]
    return None


def export_for_app(paths, app_id):
    """Paths as `app_id` can open them: document-portal copies for what its
    sandbox cannot see, the originals for what it can. None on failure."""
    import gi

    gi.require_version('Gio', '2.0')
    from gi.repository import Gio, GLib

    reuse, as_needed, export_dir = 1, 4, 8
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        name = 'org.freedesktop.portal.Documents'
        obj = '/org/freedesktop/portal/documents'
        version = bus.call_sync(
            name, obj, 'org.freedesktop.DBus.Properties', 'Get',
            GLib.Variant('(ss)', (name, 'version')), GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE, 2000, None,
        ).unpack()[0]
        result = list(paths)
        groups = {}
        for i, path in enumerate(paths):
            is_dir = os.path.isdir(path)
            if is_dir and version < 4:
                continue  # this portal cannot export folders
            groups.setdefault(is_dir, []).append(i)
        for is_dir, indexes in groups.items():
            fds = [os.open(paths[i], os.O_PATH | os.O_CLOEXEC) for i in indexes]
            try:
                flags = reuse | as_needed | (export_dir if is_dir else 0)
                reply, _out = bus.call_with_unix_fd_list_sync(
                    name, obj, name, 'AddFull',
                    GLib.Variant('(ahusas)', (list(range(len(fds))), flags, app_id, ['read'])),
                    GLib.VariantType('(asa{sv})'), Gio.DBusCallFlags.NONE, 5000,
                    Gio.UnixFDList.new_from_array(fds), None,
                )
            finally:
                for fd in fds:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
            ids, extra = reply.unpack()
            mount = bytes(extra.get('mountpoint', b'')).rstrip(b'\x00').decode() or '/run/user/%d/doc' % os.getuid()
            for i, doc_id in zip(indexes, ids):
                if doc_id:  # '' = the app can already open the original
                    result[i] = os.path.join(mount, doc_id, os.path.basename(paths[i]))
        return result
    except Exception:  # noqa: BLE001 - any portal trouble: drop the originals
        return None


def xlib():
    lib = ctypes.CDLL(ctypes.util.find_library('X11'))
    lib.XOpenDisplay.restype = ctypes.c_void_p
    lib.XInternAtom.restype = ctypes.c_ulong
    lib.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    lib.XChangeProperty.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_int,
    ]
    lib.XGetWindowProperty.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_long,
        ctypes.c_long,
        ctypes.c_int,
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_void_p),
    ]
    lib.XFree.argtypes = [ctypes.c_void_p]
    lib.XFlush.argtypes = [ctypes.c_void_p]
    display = lib.XOpenDisplay(None)
    return lib, display


def intern(lib, display, name):
    return lib.XInternAtom(display, name.encode(), 0)


def set_prop(lib, display, xid, value):
    atom = intern(lib, display, 'XdndDirectSave0')
    string = intern(lib, display, 'STRING')
    buf = ctypes.create_string_buffer(value)
    lib.XChangeProperty(display, ctypes.c_ulong(xid), atom, string, 8, 0, buf, len(value))
    lib.XFlush(display)


def get_prop(lib, display, xid):
    atom = intern(lib, display, 'XdndDirectSave0')
    actual_type = ctypes.c_ulong()
    actual_fmt = ctypes.c_int()
    nitems = ctypes.c_ulong()
    leftover = ctypes.c_ulong()
    prop = ctypes.c_void_p()
    lib.XGetWindowProperty(
        display,
        ctypes.c_ulong(xid),
        atom,
        0,
        4096,
        0,
        0,
        ctypes.byref(actual_type),
        ctypes.byref(actual_fmt),
        ctypes.byref(nitems),
        ctypes.byref(leftover),
        ctypes.byref(prop),
    )
    if not prop.value or nitems.value == 0:
        return b''
    data = ctypes.string_at(prop.value, nitems.value)
    lib.XFree(prop)
    return data


def pulse_button(release):
    libx, display = xlib()
    libxt = ctypes.CDLL(ctypes.util.find_library('Xtst'))
    libxt.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
    libxt.XTestFakeButtonEvent(display, 1, 0 if release else 1, 0)
    libx.XFlush(display)


def run_drag(paths):
    import gi

    gi.require_version('Gdk', '3.0')
    gi.require_version('GdkX11', '3.0')
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gdk, GdkX11, Gtk

    data = payloads(paths)
    views = {}  # target app id -> payloads naming files that app can open
    win = Gtk.Window(type=Gtk.WindowType.POPUP)
    win.set_default_size(1, 1)
    win.move(-200, -200)
    win.add(Gtk.Label(label='drag'))
    win.show_all()
    xid = win.get_window().get_xid()
    lib, display = xlib()
    if data['direct_save']:
        set_prop(lib, display, xid, os.path.basename(paths[0]).encode() + b'\x00')

    entries = [
        Gtk.TargetEntry.new('text/uri-list', 0, 1),
        Gtk.TargetEntry.new('text/plain', 0, 2),
        Gtk.TargetEntry.new('text/plain;charset=utf-8', 0, 2),
        Gtk.TargetEntry.new('UTF8_STRING', 0, 2),
        Gtk.TargetEntry.new('x-special/gnome-copied-files', 0, 3),
    ]
    if data['octet'] is not None:
        entries.append(Gtk.TargetEntry.new('application/octet-stream', 0, 4))
    if data['direct_save']:
        entries.append(Gtk.TargetEntry.new('XdndDirectSave0', 0, 5))

    def view_for(context):
        """Payloads as the drop target can use them (see module docstring)."""
        try:
            dest = context.get_dest_window()
            xid = GdkX11.X11Window.get_xid(dest) if dest is not None else 0
        except Exception:  # noqa: BLE001
            xid = 0
        app_id = sandbox_app(window_pid(display, xid)) if xid else None
        if not app_id:
            return data
        if app_id not in views:
            exported = export_for_app(paths, app_id)
            views[app_id] = payloads(exported) if exported else data
        return views[app_id]

    def on_data_get(_widget, context, selection, info, _time):
        if info == 1:
            selection.set_uris(view_for(context)['uris'])
        elif info == 2:
            selection.set_text(view_for(context)['plain'], -1)
        elif info == 3:
            selection.set(selection.get_target(), 8, view_for(context)['gnome'].encode())
        elif info == 4 and data['octet'] is not None:
            selection.set(selection.get_target(), 8, data['octet'])
        elif info == 5:
            raw = get_prop(lib, display, xid)
            dest = raw.split(b'\x00', 1)[0].decode('utf-8', 'replace').strip()
            ok = False
            # Basename means the target has not chosen a destination yet.
            if dest.startswith(os.sep) and os.path.abspath(dest) != paths[0]:
                try:
                    os.makedirs(os.path.dirname(dest) or os.sep, exist_ok=True)
                    shutil.copy2(paths[0], dest)
                    ok = True
                except OSError:
                    ok = False
            selection.set(selection.get_target(), 8, b'S' if ok else b'F')

    def on_end(*_args):
        Gtk.main_quit()

    win.connect('drag-data-get', on_data_get)
    win.connect('drag-end', on_end)

    actions = Gdk.DragAction.COPY | Gdk.DragAction.MOVE | Gdk.DragAction.LINK
    target_list = Gtk.TargetList.new(entries)

    def begin():
        seat = Gdk.Display.get_default().get_default_seat()
        _screen, x, y = seat.get_pointer().get_position()
        return win.drag_begin_with_coordinates(target_list, actions, 1, None, int(x), int(y))

    ctx = begin()
    if ctx is None:
        # The originating app still holds the button grab. Let it go, grab
        # from here, and press again so the gesture the user is already
        # holding continues.
        pulse_button(True)
        time.sleep(0.02)
        ctx = begin()
        pulse_button(False)
    if ctx is None:
        sys.exit(2)
    Gtk.main()


def main():
    args = sys.argv[1:]
    if args and args[0] == '--app-of':
        # Diagnostics/tests: --app-of <pid> | --app-of cgroup:<text> | --app-of info:<text>
        arg = args[1] if len(args) > 1 else ''
        if arg.startswith('cgroup:'):
            found = app_from_cgroup(arg[len('cgroup:'):])
        elif arg.startswith('info:'):
            found = app_from_flatpak_info(arg[len('info:'):])
        else:
            found = sandbox_app(int(arg)) if arg.isdigit() else None
        json.dump({'app': found}, sys.stdout)
        return
    if args and args[0] == '--export':
        # Diagnostics: --export <app-id> <paths...> prints what that app gets.
        json.dump({'paths': export_for_app(existing(args[2:]), args[1])}, sys.stdout)
        return
    if args and args[0] == '--dump':
        built = payloads(existing(args[1:]))
        json.dump(
            {
                'uri_list': built['uri_list'],
                'plain': built['plain'],
                'gnome': built['gnome'],
                'octet_len': None if built['octet'] is None else len(built['octet']),
                'direct_save': built['direct_save'],
            },
            sys.stdout,
        )
        return
    paths = existing(args)
    if not paths:
        sys.exit(1)
    run_drag(paths)


if __name__ == '__main__':
    main()
