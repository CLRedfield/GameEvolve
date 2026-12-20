#!/usr/bin/env python3
"""Read-only validation for combat-feedback-profile-v1. Python 3.9+, stdlib only."""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
import json
import math
from pathlib import Path
import re
import sys
from typing import Any, Optional

MAX_FILE_BYTES = 2_000_000
SLUG = re.compile(r'^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$')
RESULTS = {
    'damage', 'resisted', 'blocked', 'immune', 'miss', 'shield-hit',
    'shield-break', 'critical', 'control', 'kill', 'danger', 'healing',
}
PROFILE_KEYS = {
    'id', 'result', 'priority', 'hitstopMs', 'flashMs',
    'recoilTargetHeight', 'recoilReturnMs', 'particleCount',
    'impactLifetimeMs', 'cameraAmplitudeViewportRatio', 'cameraDurationMs',
    'audioGroup', 'damageNumbers', 'notes',
}


@dataclass
class ValidationResult:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


class Checker:
    def __init__(self) -> None:
        self.result = ValidationResult()

    def error(self, path: str, message: str) -> None:
        self.result.errors.append(f'{path}: {message}')

    def warn(self, path: str, message: str) -> None:
        self.result.warnings.append(f'{path}: {message}')

    def obj(self, value: Any, keys: set[str], path: str) -> Optional[dict]:
        if not isinstance(value, dict):
            self.error(path, 'expected an object')
            return None
        missing = keys.difference(value.keys())
        extra = set(value.keys()).difference(keys)
        if missing:
            self.error(path, 'missing fields: ' + ', '.join(sorted(missing)))
        if extra:
            self.error(path, 'unknown fields: ' + ', '.join(sorted(map(str, extra))))
        return value

    def text(self, value: Any, path: str, *, options: Optional[set[str]] = None,
             slug: bool = False, limit: int = 2000) -> Optional[str]:
        if not isinstance(value, str) or not value.strip():
            self.error(path, 'expected a non-empty string')
            return None
        if len(value) > limit:
            self.error(path, f'string exceeds {limit} characters')
        if options is not None and value not in options:
            self.error(path, 'expected one of: ' + ', '.join(sorted(options)))
        if slug and (len(value) > 64 or not SLUG.fullmatch(value)):
            self.error(path, 'expected a lowercase hyphenated identifier, at most 64 characters')
        return value

    def boolean(self, value: Any, path: str, *, required: Optional[bool] = None) -> None:
        if not isinstance(value, bool):
            self.error(path, 'expected a boolean')
        elif required is not None and value is not required:
            self.error(path, f'must be {str(required).lower()} for this profile contract')

    def number(self, value: Any, path: str, low: float, high: float,
               *, integer: bool = False) -> Optional[float]:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            self.error(path, 'expected an integer' if integer else 'expected a finite number')
            return None
        if isinstance(value, float) and not math.isfinite(value):
            self.error(path, 'must be finite')
            return None
        if integer and not isinstance(value, int):
            self.error(path, 'expected an integer, not a float')
            return None
        if not low <= value <= high:
            self.error(path, f'must be between {low:g} and {high:g}')
            return None
        return value


def validate_profile(document: Any) -> ValidationResult:
    """Validate configuration only; this cannot verify runtime game behavior."""
    c = Checker()
    root = c.obj(document, {
        'schema', 'genre', 'timing', 'invariants', 'accessibility', 'budget', 'profiles',
    }, '$')
    if root is None:
        return c.result
    c.text(root.get('schema'), '$.schema', options={'combat-feedback-profile-v1'})
    genre = c.text(root.get('genre'), '$.genre', options={'tower-defense', 'action', 'rts', 'other'})

    hold_cap = None
    timing = c.obj(root.get('timing'), {
        'hitstopScope', 'hitstopTimeDomain', 'maxContinuousHoldMs', 'sameTargetHoldCooldownMs',
    }, '$.timing')
    if timing is not None:
        c.text(timing.get('hitstopScope'), '$.timing.hitstopScope', options={'visual-only'})
        c.text(timing.get('hitstopTimeDomain'), '$.timing.hitstopTimeDomain',
               options={'unscaled-presentation'})
        hold_cap = c.number(timing.get('maxContinuousHoldMs'), '$.timing.maxContinuousHoldMs', 0, 200)
        cooldown = c.number(timing.get('sameTargetHoldCooldownMs'),
                            '$.timing.sameTargetHoldCooldownMs', 0, 2000)
        if hold_cap is not None and cooldown is not None and cooldown < hold_cap:
            c.warn('$.timing', 'hold cooldown is shorter than the continuous-hold cap; inspect sustained freeze risk')

    invariants = c.obj(root.get('invariants'), {
        'feedbackChangesSimulation', 'separatePresentationRandom', 'preserveCriticalSignals',
    }, '$.invariants')
    if invariants is not None:
        for key, expected in {
            'feedbackChangesSimulation': False,
            'separatePresentationRandom': True,
            'preserveCriticalSignals': True,
        }.items():
            c.boolean(invariants.get(key), '$.invariants.' + key, required=expected)

    access = c.obj(root.get('accessibility'), {
        'cameraShakeEnabled', 'respectSystemReducedMotion', 'allowFullScreenFlash',
        'reducedFlashMultiplier', 'reducedMotionMultipliers',
    }, '$.accessibility')
    if access is not None:
        c.boolean(access.get('cameraShakeEnabled'), '$.accessibility.cameraShakeEnabled')
        c.boolean(access.get('respectSystemReducedMotion'), '$.accessibility.respectSystemReducedMotion')
        c.boolean(access.get('allowFullScreenFlash'), '$.accessibility.allowFullScreenFlash', required=False)
        c.number(access.get('reducedFlashMultiplier'), '$.accessibility.reducedFlashMultiplier', 0, 1)
        multipliers = c.obj(access.get('reducedMotionMultipliers'),
                            {'cameraShake', 'recoil', 'flash', 'hitstop', 'particles'},
                            '$.accessibility.reducedMotionMultipliers')
        if multipliers is not None:
            for key in ('cameraShake', 'recoil', 'flash', 'hitstop', 'particles'):
                number = c.number(multipliers.get(key),
                                  '$.accessibility.reducedMotionMultipliers.' + key, 0, 1)
                if key == 'cameraShake' and number is not None and number != 0:
                    c.error('$.accessibility.reducedMotionMultipliers.cameraShake',
                            'must be zero in reduced-motion mode')

    budget_values: dict[str, Optional[float]] = {}
    budget = c.obj(root.get('budget'), {
        'enabled', 'maxParticles', 'hardMaxParticles', 'maxAudioVoices',
        'hardMaxAudioVoices', 'reservedCriticalAudioVoices',
        'sameTargetFeedbackIntervalMs', 'maxFloatingNumbers',
        'maxCameraAmplitudeViewportRatio', 'cameraCooldownMs',
    }, '$.budget')
    if budget is not None:
        c.boolean(budget.get('enabled'), '$.budget.enabled')
        for key, low, high, integer in (
            ('maxParticles', 0, 1000000, True),
            ('hardMaxParticles', 1, 1000000, True),
            ('maxAudioVoices', 0, 512, True),
            ('hardMaxAudioVoices', 1, 512, True),
            ('reservedCriticalAudioVoices', 0, 512, True),
            ('sameTargetFeedbackIntervalMs', 0, 2000, False),
            ('maxFloatingNumbers', 0, 10000, True),
            ('maxCameraAmplitudeViewportRatio', 0, 0.02, False),
            ('cameraCooldownMs', 0, 10000, False),
        ):
            budget_values[key] = c.number(budget.get(key), '$.budget.' + key, low, high, integer=integer)
        for small, big in (
            ('maxParticles', 'hardMaxParticles'),
            ('maxAudioVoices', 'hardMaxAudioVoices'),
            ('reservedCriticalAudioVoices', 'maxAudioVoices'),
        ):
            a, b = budget_values.get(small), budget_values.get(big)
            if a is not None and b is not None and a > b:
                c.error('$.budget.' + small, f'must not exceed {big}')
        amp = budget_values.get('maxCameraAmplitudeViewportRatio')
        if genre == 'tower-defense' and amp is not None and amp > 0.005:
            c.warn('$.budget.maxCameraAmplitudeViewportRatio', 'large camera budget for a tactical view; validate readability')

    profiles = root.get('profiles')
    if not isinstance(profiles, list) or not profiles:
        c.error('$.profiles', 'expected a non-empty array')
        return c.result
    if len(profiles) > 256:
        c.error('$.profiles', 'at most 256 profiles are supported by this validator')
        return c.result

    identifiers: set[str] = set()
    for index, value in enumerate(profiles):
        path = f'$.profiles[{index}]'
        p = c.obj(value, PROFILE_KEYS, path)
        if p is None:
            continue
        identifier = c.text(p.get('id'), path + '.id', slug=True)
        if identifier is not None:
            if identifier in identifiers:
                c.error(path + '.id', 'duplicate profile id')
            identifiers.add(identifier)
        c.text(p.get('result'), path + '.result', options=RESULTS)
        priority = c.text(p.get('priority'), path + '.priority', options={'routine', 'important', 'critical'})
        c.text(p.get('audioGroup'), path + '.audioGroup', slug=True)
        c.text(p.get('damageNumbers'), path + '.damageNumbers', options={'aggregate', 'individual', 'off'})
        c.text(p.get('notes'), path + '.notes')
        values: dict[str, Optional[float]] = {}
        for key, low, high, integer in (
            ('hitstopMs', 0, 200, False),
            ('flashMs', 0, 250, False),
            ('recoilTargetHeight', 0, 0.25, False),
            ('recoilReturnMs', 0, 2000, False),
            ('particleCount', 0, 1000000, True),
            ('impactLifetimeMs', 0, 5000, False),
            ('cameraAmplitudeViewportRatio', 0, 0.02, False),
            ('cameraDurationMs', 0, 1000, False),
        ):
            values[key] = c.number(p.get(key), path + '.' + key, low, high, integer=integer)
        hold, flash = values['hitstopMs'], values['flashMs']
        recoil, recovery = values['recoilTargetHeight'], values['recoilReturnMs']
        particles, lifetime = values['particleCount'], values['impactLifetimeMs']
        amp, duration = values['cameraAmplitudeViewportRatio'], values['cameraDurationMs']
        if hold is not None:
            if hold_cap is not None and hold > hold_cap:
                c.error(path + '.hitstopMs', 'exceeds maxContinuousHoldMs')
            if hold > 60:
                c.warn(path + '.hitstopMs', 'long hold; test high attack rates and catch-up')
        if flash is not None and flash > 100:
            c.warn(path + '.flashMs', 'long highlight; test repeated hits and reduced-flash mode')
        if recoil is not None:
            if recoil > 0 and recovery == 0:
                c.error(path + '.recoilReturnMs', 'positive recoil requires a positive return duration')
            if recoil > 0.08:
                c.warn(path + '.recoilTargetHeight', 'large displacement; verify grid readability and hit testing')
        if particles is not None:
            hard = budget_values.get('hardMaxParticles')
            soft = budget_values.get('maxParticles')
            if hard is not None and particles > hard:
                c.error(path + '.particleCount', 'one burst exceeds the hard particle cap')
            if soft is not None and particles > soft:
                c.warn(path + '.particleCount', 'one burst exceeds the preferred particle budget')
            if particles > 0 and lifetime == 0:
                c.error(path + '.impactLifetimeMs', 'particles require a positive lifetime')
        if amp is not None:
            cap = budget_values.get('maxCameraAmplitudeViewportRatio')
            if cap is not None and amp > cap:
                c.error(path + '.cameraAmplitudeViewportRatio', 'exceeds the global camera amplitude cap')
            if genre == 'tower-defense' and priority == 'routine' and amp != 0:
                c.error(path + '.cameraAmplitudeViewportRatio', 'routine tower-defense feedback must not request camera shake')
            if duration is not None and ((amp == 0) != (duration == 0)):
                c.error(path + '.cameraDurationMs', 'amplitude and duration must either both be zero or both be positive')
    return c.result


def _unique_object(pairs: list[tuple[str, Any]]) -> dict:
    result: dict = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate JSON key: {key}')
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError(f'non-standard JSON numeric constant: {value}')


def load_document(path: Path) -> Any:
    """Read a small local UTF-8 JSON file, rejecting ambiguous/non-standard JSON."""
    if path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError(f'file exceeds {MAX_FILE_BYTES} bytes')
    text = path.read_text(encoding='utf-8-sig')
    return json.loads(text, object_pairs_hook=_unique_object, parse_constant=_reject_constant)


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile', type=Path, help='Local combat-feedback-profile-v1 JSON file')
    parser.add_argument('--strict', action='store_true', help='Treat tuning warnings as a failed check')
    args = parser.parse_args(argv)
    try:
        document = load_document(args.profile)
    except (OSError, UnicodeError, ValueError, RecursionError) as exc:
        print(f'[READ ERROR] {exc}', file=sys.stderr)
        return 2
    result = validate_profile(document)
    for error in result.errors:
        print('[ERROR] ' + error)
    for warning in result.warnings:
        print('[WARN] ' + warning)
    if result.errors or (args.strict and result.warnings):
        print(f'FAIL: {len(result.errors)} error(s), {len(result.warnings)} warning(s).')
        return 1
    print(f'PASS: {len(document["profiles"])} profile(s), {len(result.warnings)} warning(s).')
    print('Configuration only; runtime, visual quality and accessibility still require testing.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
