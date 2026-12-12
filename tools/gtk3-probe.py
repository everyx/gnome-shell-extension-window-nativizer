#!/usr/bin/env python3
"""
Minimal GTK3 CSD probe client for Window Nativizer E2E testing.
Creates a standard GTK3 client window with client-side decorations (CSD),
a header bar, and Adwaita background color (#f6f5f4).

Env overrides, so one probe can stand in for several subjects without a second
client: WN_PROBE_APP_ID (the default is single-instance, so parallel probes
need distinct ids), WN_PROBE_TITLE, WN_PROBE_BODY (#rrggbb body colour),
WN_PROBE_SIZE=WxH (default size instead of the 600x450 content request), and
WN_PROBE_HOLD_MS (close the window after that long, like e2e-client.py --hold).
With no env set the window is the one the subpixel-phase check has always used.

WN_PROBE_APP_ID is the only override that changes how the window is built: it
puts the window on a GtkApplication, which is what makes the compositor report
the application id the decoration check looks its subjects up by. Without it
the window is a plain Gtk.Window - the application registration delays the
first configure by seconds in a loaded session, which the subpixel-phase
moves in the e2e suite cannot wait out.
"""
import os
import re
import sys
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Gdk, GLib


def main():
    size = re.match(r'^(\d+)x(\d+)$', os.environ.get('WN_PROBE_SIZE', ''))
    body = os.environ.get('WN_PROBE_BODY', '#f6f5f4')
    hold_ms = int(os.environ.get('WN_PROBE_HOLD_MS', '0') or 0)
    title = os.environ.get('WN_PROBE_TITLE', 'GTK3 CSD Probe')

    provider = Gtk.CssProvider()
    provider.load_from_data(f"""
        window, window.background, box {{
            background-color: {body};
        }}
    """.encode())
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(),
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    )

    def build(win):
        win.set_title(title)
        hb = Gtk.HeaderBar()
        hb.set_title(title)
        hb.set_show_close_button(True)
        win.set_titlebar(hb)
        if size:
            win.set_default_size(int(size.group(1)), int(size.group(2)))

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        if not size:
            box.set_size_request(600, 450)
        win.add(box)

        if hold_ms:
            def close_later():
                win.destroy()
                return GLib.SOURCE_REMOVE
            GLib.timeout_add(hold_ms, close_later)

        win.show_all()
        return win

    app_id = os.environ.get('WN_PROBE_APP_ID')
    if app_id:
        app = Gtk.Application(application_id=app_id)
        app.connect('activate', lambda application: build(
            Gtk.ApplicationWindow(application=application)))
        sys.exit(app.run(None))

    win = build(Gtk.Window(type=Gtk.WindowType.TOPLEVEL))
    win.connect("destroy", Gtk.main_quit)
    Gtk.main()


if __name__ == '__main__':
    main()
