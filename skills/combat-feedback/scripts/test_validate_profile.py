#!/usr/bin/env python3
"""Regression tests for the bundled read-only configuration validator."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from validate_profile import load_document, validate_profile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'validate_profile.py'
EXAMPLE = ROOT / 'assets' / 'feedback-profile.example.json'


class ValidatorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.data = load_document(EXAMPLE)

    def assert_invalid(self) -> None:
        self.assertTrue(validate_profile(self.data).errors)

    def run_cli_text(self, text: str, *args: str) -> subprocess.CompletedProcess:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'profile.json'
            path.write_text(text, encoding='utf-8')
            return subprocess.run([sys.executable, str(SCRIPT), str(path), *args],
                                  capture_output=True, text=True, check=False)

    def test_example_passes_without_warnings(self) -> None:
        result = validate_profile(self.data)
        self.assertEqual(result.errors, [])
        self.assertEqual(result.warnings, [])

    def test_does_not_mutate_input(self) -> None:
        before = copy.deepcopy(self.data)
        validate_profile(self.data)
        self.assertEqual(before, self.data)

    def test_wrong_root(self) -> None:
        self.assertFalse(validate_profile([]).ok)

    def test_missing_field(self) -> None:
        del self.data['timing']
        self.assert_invalid()

    def test_unknown_field(self) -> None:
        self.data['profiles'][0]['hitstopSeconds'] = 1
        self.assert_invalid()

    def test_wrong_schema(self) -> None:
        self.data['schema'] = 'abyss-feedback-profile-v1'
        self.assert_invalid()

    def test_wrong_object_type(self) -> None:
        self.data['budget'] = []
        self.assert_invalid()

    def test_empty_profiles(self) -> None:
        self.data['profiles'] = []
        self.assert_invalid()

    def test_duplicate_identifier(self) -> None:
        self.data['profiles'][1]['id'] = self.data['profiles'][0]['id']
        self.assert_invalid()

    def test_invalid_identifier(self) -> None:
        self.data['profiles'][0]['id'] = 'Heavy Hit'
        self.assert_invalid()

    def test_unknown_result(self) -> None:
        self.data['profiles'][0]['result'] = 'maybe-hit'
        self.assert_invalid()

    def test_boolean_is_not_number(self) -> None:
        self.data['profiles'][0]['hitstopMs'] = True
        self.assert_invalid()

    def test_float_is_not_integer_count(self) -> None:
        self.data['profiles'][0]['particleCount'] = 2.0
        self.assert_invalid()

    def test_negative_duration(self) -> None:
        self.data['profiles'][0]['flashMs'] = -1
        self.assert_invalid()

    def test_non_finite_number(self) -> None:
        for value in (float('nan'), float('inf'), float('-inf')):
            with self.subTest(value=value):
                self.data['profiles'][0]['hitstopMs'] = value
                self.assert_invalid()

    def test_simulation_change_rejected(self) -> None:
        self.data['invariants']['feedbackChangesSimulation'] = True
        self.assert_invalid()

    def test_shared_random_rejected(self) -> None:
        self.data['invariants']['separatePresentationRandom'] = False
        self.assert_invalid()

    def test_critical_signal_loss_rejected(self) -> None:
        self.data['invariants']['preserveCriticalSignals'] = False
        self.assert_invalid()

    def test_global_hitstop_rejected(self) -> None:
        self.data['timing']['hitstopScope'] = 'global'
        self.assert_invalid()

    def test_hold_exceeds_cap(self) -> None:
        self.data['profiles'][0]['hitstopMs'] = 100
        self.assert_invalid()

    def test_soft_budget_cannot_exceed_hard_budget(self) -> None:
        self.data['budget']['maxParticles'] = 1900
        self.assert_invalid()

    def test_reserved_voices_are_within_total(self) -> None:
        self.data['budget']['reservedCriticalAudioVoices'] = 11
        self.assert_invalid()

    def test_reduced_motion_disables_camera(self) -> None:
        self.data['accessibility']['reducedMotionMultipliers']['cameraShake'] = 0.5
        self.assert_invalid()

    def test_fullscreen_flash_rejected(self) -> None:
        self.data['accessibility']['allowFullScreenFlash'] = True
        self.assert_invalid()

    def test_routine_tower_defense_shake_rejected(self) -> None:
        self.data['profiles'][0]['cameraAmplitudeViewportRatio'] = 0.001
        self.data['profiles'][0]['cameraDurationMs'] = 100
        self.assert_invalid()

    def test_action_routine_camera_allowed(self) -> None:
        self.data['genre'] = 'action'
        self.data['profiles'][0]['cameraAmplitudeViewportRatio'] = 0.001
        self.data['profiles'][0]['cameraDurationMs'] = 100
        self.assertTrue(validate_profile(self.data).ok)

    def test_nonzero_camera_requires_duration(self) -> None:
        self.data['profiles'][4]['cameraDurationMs'] = 0
        self.assert_invalid()

    def test_camera_global_cap(self) -> None:
        self.data['profiles'][4]['cameraAmplitudeViewportRatio'] = 0.004
        self.assert_invalid()

    def test_nonzero_recoil_requires_recovery(self) -> None:
        self.data['profiles'][0]['recoilReturnMs'] = 0
        self.assert_invalid()

    def test_particles_require_lifetime(self) -> None:
        self.data['profiles'][0]['impactLifetimeMs'] = 0
        self.assert_invalid()

    def test_long_flash_is_warning(self) -> None:
        self.data['profiles'][0]['flashMs'] = 150
        result = validate_profile(self.data)
        self.assertTrue(result.ok)
        self.assertTrue(result.warnings)

    def test_cli_strict_valid(self) -> None:
        result = self.run_cli_text(json.dumps(self.data), '--strict')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('PASS:', result.stdout)

    def test_cli_strict_rejects_warning(self) -> None:
        self.data['profiles'][0]['flashMs'] = 150
        result = self.run_cli_text(json.dumps(self.data), '--strict')
        self.assertEqual(result.returncode, 1)

    def test_cli_default_allows_warning(self) -> None:
        self.data['profiles'][0]['flashMs'] = 150
        result = self.run_cli_text(json.dumps(self.data))
        self.assertEqual(result.returncode, 0)
        self.assertIn('[WARN]', result.stdout)

    def test_cli_invalid_json(self) -> None:
        self.assertEqual(self.run_cli_text('{broken').returncode, 2)

    def test_cli_duplicate_json_key(self) -> None:
        self.assertEqual(self.run_cli_text('{"schema":1,"schema":2}').returncode, 2)

    def test_cli_nonstandard_nan(self) -> None:
        self.assertEqual(self.run_cli_text('{"x":NaN}').returncode, 2)

    def test_cli_missing_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            result = subprocess.run([sys.executable, str(SCRIPT), str(Path(folder) / 'absent.json')],
                                    capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 2)

    def test_utf8_bom_accepted(self) -> None:
        self.assertEqual(self.run_cli_text('\ufeff' + json.dumps(self.data)).returncode, 0)

    def test_excessive_file_size_rejected(self) -> None:
        self.assertEqual(self.run_cli_text(' ' * 2_000_001).returncode, 2)


if __name__ == '__main__':
    unittest.main(verbosity=2)
