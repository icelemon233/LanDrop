import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from landrop.errors import AppError
from landrop.state import State


class PreferenceCompatibilityTests(unittest.TestCase):
    def test_existing_window_preferences_are_read_without_a_gui_module(self):
        with tempfile.TemporaryDirectory(prefix='landrop-preferences-') as temporary:
            directory = Path(temporary)
            state = State(directory, test_mode=True)
            state.set_window_preference('windowTheme', 'dark')
            state.set_window_preference('windowCloseBehavior', 'exit')
            state.set_window_preference('trayNoticeSeen', True)
            restored = State(directory, test_mode=True)
            self.assertEqual(restored.config['preferences'], {'windowTheme': 'dark', 'windowCloseBehavior': 'exit', 'trayNoticeSeen': True})

    def test_failed_preference_commit_keeps_the_previous_saved_value(self):
        with tempfile.TemporaryDirectory(prefix='landrop-preferences-') as temporary:
            state = State(Path(temporary), test_mode=True)
            state.set_window_preference('windowCloseBehavior', 'tray')
            with patch.object(state.settings, 'commit', side_effect=AppError('synthetic save failure', 507)):
                with self.assertRaises(AppError):
                    state.set_window_preference('windowCloseBehavior', 'exit')
            self.assertEqual(state.config['preferences']['windowCloseBehavior'], 'tray')
