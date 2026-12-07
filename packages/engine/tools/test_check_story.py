"""Unit tests for the audio checks in check_story.py (nuoikenh#75).

  python3 -m unittest discover -s tools -p 'test_*.py'
"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import check_story  # noqa: E402


class AudioProblem(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.public = os.path.join(self.tmp.name, 'public')
        os.makedirs(os.path.join(self.public, 'sfx'))
        open(os.path.join(self.public, 'sfx', 'ok.wav'), 'wb').close()
        open(os.path.join(self.tmp.name, 'secret.wav'), 'wb').close()

    def tearDown(self):
        self.tmp.cleanup()

    def problem(self, value):
        return check_story.audio_problem(value, public=self.public)

    def test_unset_is_silence(self):
        self.assertIsNone(self.problem(None))

    def test_empty_string_is_silence(self):
        self.assertIsNone(self.problem(''))

    def test_existing_file_passes(self):
        self.assertIsNone(self.problem('sfx/ok.wav'))

    def test_missing_file_fails(self):
        self.assertIn('not found', self.problem('wind.wav'))

    def test_file_outside_public_fails(self):
        self.assertIn('outside', self.problem('../secret.wav'))
        self.assertIn('outside', self.problem(os.path.join(self.tmp.name, 'secret.wav')))

    def test_non_string_fails(self):
        self.assertIn('must be a file name', self.problem(3))


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class StoryCheck(unittest.TestCase):
    def setUp(self):
        self.cwd = os.getcwd()
        os.chdir(ROOT)  # check_story reads public/ relative to the repo root

    def tearDown(self):
        os.chdir(self.cwd)

    def errors_for(self, audio):
        beat = {'text': 'In 2560 BC the crew moved one block a day', 'action': 'idle'}
        story = {'name': 'demo', 'shots': [{'id': 'one', 'audio': audio, 'beats': [beat]}]}
        errors, _ = check_story.check(story)
        return [e for e in errors if 'audio' in e]

    def test_missing_file_names_story_and_field(self):
        (err,) = self.errors_for({'ambience': 'no-such-file.wav'})
        self.assertIn('demo', err)
        self.assertIn('audio.ambience', err)

    def test_unset_and_empty_pass(self):
        self.assertEqual(self.errors_for({}), [])
        self.assertEqual(self.errors_for({'impact': ''}), [])

    def test_audio_must_be_an_object(self):
        self.assertEqual(len(self.errors_for('wind.wav')), 1)


if __name__ == '__main__':
    unittest.main()
