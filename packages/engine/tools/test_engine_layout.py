"""Layout rules of the Canvas engine (nuoikenh#95, card #53 AC), run by npm run test:tools.

- No module-level mutable state under src/canvas: no top-level `let` or `var`. Per-scene state lives
  on the SceneContext that createSceneContext(spec) builds for each CanvasScene instance.
- src/canvas/core, scene and rig are plain TypeScript: they import nothing from React, Remotion, the
  canvas drawing code or CanvasScene, and do not touch a canvas or the DOM.
"""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'canvas')
PURE = ('core', 'scene', 'rig')
DRAWING = ('draw', 'environments')  # canvas, but no React or Remotion: stills can draw without a composition
MAX_LINES = 600
FORBIDDEN_IMPORT = re.compile(r"""from\s+['"](react|remotion|@remotion/[^'"]*|[^'"]*CanvasScene|[^'"]*/(?:draw|environments|library)(?:/[^'"]*)?|[^'"]*/font)['"]""")
FRAMEWORK_IMPORT = re.compile(r"""from\s+['"](react|remotion|@remotion/[^'"]*|[^'"]*CanvasScene|[^'"]*/library(?:/[^'"]*)?|[^'"]*/font)['"]""")
# Canvas types, and DOM access (`window.` / `document.`): a parameter may still be called `window`.
FORBIDDEN_USE = re.compile(r'\b(CanvasRenderingContext2D|CanvasGradient|HTMLCanvasElement|(?<![\w.])(?:document|window)(?=\.))\b')


def sources(base):
    for folder, _, files in os.walk(base):
        for name in sorted(files):
            if name.endswith(('.ts', '.tsx')):
                yield os.path.join(folder, name)


def code(text):
    """The text without comments, so a comment may name what the code must not use."""
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    return re.sub(r'(?<!:)//.*', '', text)


class EngineLayout(unittest.TestCase):
    def test_no_module_level_mutable_state(self):
        found = []
        for path in sources(ROOT):
            with open(path, encoding='utf-8') as fh:
                text = fh.read()
            for n, line in enumerate(text.split('\n'), 1):
                if re.match(r'(export\s+)?(let|var)\s', line):
                    found.append(f'{os.path.relpath(path, ROOT)}:{n}: {line.strip()}')
        self.assertEqual(found, [], 'module-level let/var under src/canvas')

    def test_no_file_over_600_lines(self):
        found = []
        for path in sources(ROOT):
            with open(path, encoding='utf-8') as fh:
                n = len(fh.read().rstrip('\n').split('\n'))
            if n > MAX_LINES:
                found.append(f'{os.path.relpath(path, ROOT)}: {n} lines')
        self.assertEqual(found, [], f'files under src/canvas over {MAX_LINES} lines (nuoikenh#96)')

    def test_drawing_imports_no_react_or_remotion(self):
        found = []
        for sub in DRAWING:
            for path in sources(os.path.join(ROOT, sub)):
                with open(path, encoding='utf-8') as fh:
                    text = code(fh.read())
                found += [f'{os.path.relpath(path, ROOT)}: imports {m.group(1)}' for m in FRAMEWORK_IMPORT.finditer(text)]
        self.assertEqual(found, [])

    def test_pure_modules_import_no_react_remotion_or_canvas(self):
        found = []
        for sub in PURE:
            for path in sources(os.path.join(ROOT, sub)):
                with open(path, encoding='utf-8') as fh:
                    text = code(fh.read())
                rel = os.path.relpath(path, ROOT)
                found += [f'{rel}: imports {m.group(1)}' for m in FORBIDDEN_IMPORT.finditer(text)]
                found += [f'{rel}: uses {m.group(1)}' for m in FORBIDDEN_USE.finditer(text)]
        self.assertEqual(found, [])

    def test_the_rules_see_a_violation(self):
        self.assertTrue(FORBIDDEN_IMPORT.search("import React from 'react';"))
        self.assertTrue(FORBIDDEN_IMPORT.search("import {staticFile} from 'remotion';"))
        self.assertTrue(FORBIDDEN_IMPORT.search("import {ENVIRONMENTS} from '../environments/index';"))
        self.assertTrue(FORBIDDEN_IMPORT.search("import {resolveSet} from '../library/load';"))
        self.assertTrue(FRAMEWORK_IMPORT.search("import {spring} from 'remotion';"))
        self.assertFalse(FRAMEWORK_IMPORT.search("import {rng} from '../core/rng';"))
        self.assertTrue(FORBIDDEN_IMPORT.search("import {x} from '../CanvasScene';"))
        self.assertTrue(FORBIDDEN_USE.search('const f = (ctx: CanvasRenderingContext2D) => 1;'))
        self.assertTrue(FORBIDDEN_USE.search('const w = window.innerWidth;'))
        self.assertFalse(FORBIDDEN_USE.search('const follow = (f: number, window = 30) => f + window;'))
        self.assertFalse(FORBIDDEN_USE.search(code('// draws nothing on a CanvasRenderingContext2D')))


if __name__ == '__main__':
    unittest.main()
