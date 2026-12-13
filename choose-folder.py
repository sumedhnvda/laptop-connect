"""Open the desktop folder chooser locally. No remote input is accepted."""
import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk, GLib

Gtk.init()
loop = GLib.MainLoop()
dialog = Gtk.FileChooserNative.new(
    "Add a folder to Laptop Connect", None, Gtk.FileChooserAction.SELECT_FOLDER,
    "Add folder", "Cancel"
)


def chosen(chooser, response):
    if response == Gtk.ResponseType.ACCEPT:
        directory = chooser.get_file().get_path()
        if directory:
            print(directory, end="")
    loop.quit()


dialog.connect("response", chosen)
dialog.show()
loop.run()
