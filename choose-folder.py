"""Open the desktop folder chooser locally (GTK 4 or GTK 3 / XDG Desktop Portal). No remote input is accepted."""
import sys
import gi

version = None
for candidate in ("4.0", "3.0"):
    try:
        gi.require_version("Gtk", candidate)
        version = candidate
        break
    except ValueError:
        continue

if version is None:
    sys.exit(2)

from gi.repository import Gtk, GLib

if version == "4.0":
    Gtk.init()
    loop = GLib.MainLoop()
    dialog = Gtk.FileChooserNative.new(
        "Choose a folder for Foldway",
        None,
        Gtk.FileChooserAction.SELECT_FOLDER,
        "Select folder",
        "Cancel",
    )

    def chosen(chooser, response):
        if response == Gtk.ResponseType.ACCEPT:
            f = chooser.get_file()
            directory = f.get_path() if f else None
            if directory:
                print(directory, end="")
        loop.quit()

    dialog.connect("response", chosen)
    dialog.show()
    loop.run()
else:
    dialog = Gtk.FileChooserNative.new(
        "Choose a folder for Foldway",
        None,
        Gtk.FileChooserAction.SELECT_FOLDER,
        "Select folder",
        "Cancel",
    )
    response = dialog.run()
    if response == Gtk.ResponseType.ACCEPT:
        directory = dialog.get_filename()
        if directory:
            print(directory, end="")
    dialog.destroy()
