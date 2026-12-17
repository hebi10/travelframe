#!/usr/bin/env python3
import hashlib
import unittest
from unittest.mock import patch

import verify_android10_album as check


class Android10AlbumTest(unittest.TestCase):
    name = 'video-test_1.mp4'
    row = ('Row: 0 _id=123, _display_name=video-test_1.mp4, relative_path=DCIM/Body Frame/, '
           'mime_type=video/mp4, is_pending=0')

    def test_exact_published_row_required(self):
        self.assertEqual(check.published_row(self.row + '\n', self.name)['_id'], '123')
        for row in ('', 'No result found.', self.row + '\n' + self.row, self.row + ', _id=123',
                    self.row.replace('=123', '=123/other'), self.row.replace('=0', '=1'),
                    self.row.replace('DCIM', 'Pictures'), self.row.replace('video/mp4', 'image/png'),
                    self.row.replace(self.name, 'other.mp4'), self.row.split(', is_pending')[0]):
            with self.subTest(row=row), self.assertRaises(ValueError):
                check.published_row(row, self.name)

    def test_full_byte_equality_and_existing_private_evidence_required(self):
        data = b'\x00\x00\x00\x18ftyp' + bytes(range(64))
        record = dict(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
        self.assertEqual(check.verify_copy(data, data, record), record['sha256'])
        for copy, evidence in ((data[:-1], record), (data[:-1] + b'X', record),
                               (data, dict(record, sha256='f' * 64)), (data, dict(record, bytes=1))):
            with self.assertRaises(ValueError):
                check.verify_copy(data, copy, evidence)

    @patch.dict(check.os.environ, {'EXPECTED_ANDROID_SDK': '30'})
    @patch.object(check.qa, 'Device')
    def test_no_device_access_off_target(self, device):
        with self.assertRaises(RuntimeError):
            check.verify(None)
        device.assert_not_called()


if __name__ == '__main__':
    unittest.main()
