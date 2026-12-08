"""Checks for scripts/licenses.py; run by `task check-licenses`."""
import os
import tempfile
import unittest

from licenses import allowed, classify

MIT = "Permission is hereby granted, free of charge, to any person obtaining a copy"
APACHE = "Apache License\nVersion 2.0, January 2004"


def classify_text(text):
    with tempfile.TemporaryDirectory() as d:
        with open(os.path.join(d, "LICENSE"), "w") as f:
            f.write(text)
        return classify(d)


class Allowed(unittest.TestCase):
    def test_expressions(self):
        for expr in ("MIT", "MIT OR GPL-3.0", "(MIT OR Apache-2.0) AND BSD-3-Clause",
                     "Apache-2.0 AND MIT AND BSD-3-Clause"):
            self.assertTrue(allowed(expr), expr)
        for expr in ("(MIT OR Apache-2.0) AND GPL-3.0", "GPL-3.0 AND MIT OR GPL-2.0",
                     "MIT AND (GPL-3.0 OR AGPL-3.0)", "(MIT", "MIT)", "MIT AND",
                     "Apache-2.0 WITH LLVM-exception", "mit or GPL-3.0", "UNKNOWN (LICENSE)"):
            self.assertFalse(allowed(expr), expr)


class Classify(unittest.TestCase):
    def test_permissive(self):
        self.assertEqual(classify_text(MIT), "MIT")
        self.assertEqual(classify_text(APACHE + "\n" + MIT), "Apache-2.0 AND MIT")

    def test_mpl_secondary_license_definition(self):
        mpl = ("Mozilla Public License Version 2.0\n1.12. \"Secondary License\" means either the GNU "
               "General Public License, Version 2.0, the GNU Lesser General Public License, Version "
               "2.1, the GNU Affero General Public License, Version 3.0, or any later versions of "
               "those licenses.")
        self.assertEqual(classify_text(mpl), "MPL-2.0")
        self.assertFalse(allowed(classify_text(mpl + "\nAlso under the GNU General Public License.")))

    def test_denied_text_is_not_hidden(self):
        cases = [
            MIT + "\nThis file is distributed under the GNU General Public License v3.",
            APACHE + '\n"Commons Clause" License Condition v1.0',
            "Redistribution and use in source and binary forms ... 3. All advertising materials "
            "mentioning features or use of this software must display ... endorse or promote",
        ]
        for text in cases:
            self.assertFalse(allowed(classify_text(text)), text)


if __name__ == "__main__":
    unittest.main()
