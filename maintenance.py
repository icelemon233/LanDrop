"""Standalone PyInstaller entry for installer and uninstall maintenance."""
from landrop.maintenance_control import main

if __name__ == '__main__':
    raise SystemExit(main())
