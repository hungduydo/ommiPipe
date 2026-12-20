"""The environment registry and preset validation (nuoikenh#96).

Bundles tests/unit/presets.ts with the engine's own esbuild (installed by npm ci) and runs it in node.
"""
import json
import os
import subprocess
import tempfile
import unittest

ENGINE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
ESBUILD = os.path.join(ENGINE, 'node_modules', '.bin', 'esbuild')
CURRENT = ['giza', 'giza-wide', 'quarry', 'river', 'boat']


class Environments(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not os.path.exists(ESBUILD):
            raise unittest.SkipTest('run npm ci in packages/engine first')
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, 'presets.mjs')
            subprocess.run([ESBUILD, os.path.join(ENGINE, 'tests', 'unit', 'presets.ts'), '--bundle', '--platform=node',
                            '--format=esm', '--log-level=warning', f'--outfile={out}'], check=True)
            cls.r = json.loads(subprocess.run(['node', out], check=True, capture_output=True, text=True).stdout)

    def test_every_current_preset_is_registered(self):
        self.assertEqual(sorted(self.r['ids']), sorted(CURRENT))
        self.assertTrue(self.r['idsMatchKeys'])

    def test_registered_presets_pass_validation(self):
        for pid, errs in self.r['known'].items():
            self.assertEqual(errs, [], pid)
        self.assertEqual(self.r['none'], [])

    def test_an_unknown_preset_fails_naming_it(self):
        for where, errs in (('background.preset', self.r['background']), ('shots[0].preset', self.r['shot'])):
            self.assertEqual(len(errs), 1, errs)
            self.assertIn(where, errs[0])
            self.assertIn('"mars"', errs[0])
            self.assertIn('giza', errs[0])  # lists the known ones

    def test_the_renderer_refuses_an_unknown_id(self):
        self.assertIn('"mars"', self.r['thrown'])


if __name__ == '__main__':
    unittest.main()
