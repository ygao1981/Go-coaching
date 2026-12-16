import unittest

from app.core import replay
from app.sgf import SgfError, export_sgf, parse_sgf


class SgfTests(unittest.TestCase):
    def test_escaped_unicode_roundtrip(self):
        source = r"(;FF[4]GM[1]SZ[9]KM[7.5]RU[Chinese]GN[亲子\]棋\\谱];B[aa]C[先想\]一想\\再下];W[])"
        first = parse_sgf(source)
        second = parse_sgf(export_sgf(first))
        self.assertEqual(first["title"], "亲子]棋\\谱")
        self.assertEqual(first["moves"], second["moves"])
        self.assertEqual(first["title"], second["title"])
        self.assertEqual(first["moves"][1]["x"], None)

    def test_escaped_line_continuation(self):
        parsed = parse_sgf("(;SZ[9]KM[7.5]RU[Chinese];B[aa]C[一\\\r\n二])")
        self.assertEqual(parsed["moves"][0]["comment"], "一二")

    def test_legacy_pass(self):
        parsed = parse_sgf("(;SZ[19]RU[Japanese]KM[6.5];B[tt];W[])")
        self.assertEqual([move["x"] for move in parsed["moves"]], [None, None])

    def test_handicap_setup_and_compressed_points(self):
        parsed = parse_sgf("(;SZ[9]RU[Chinese]KM[0.5]HA[4]AB[aa:bb]PL[W];W[cc])")
        self.assertEqual(len(parsed["initial_stones"]), 4)
        self.assertEqual(parsed["initial_player"], "W")
        self.assertEqual(replay(parsed)["move_number"], 1)
        restored = parse_sgf(export_sgf(parsed))
        self.assertEqual(restored["initial_stones"], parsed["initial_stones"])
        self.assertEqual(restored["handicap"], 4)

    def test_main_variation_and_collection_warning(self):
        parsed = parse_sgf("(;SZ[9]KM[7.5]RU[Chinese];B[aa](;W[bb];B[cc])(;W[dd]))(;SZ[9];B[ee])")
        self.assertEqual([(m["x"], m["y"]) for m in parsed["moves"]], [(0, 0), (1, 1), (2, 2)])
        self.assertTrue(any("多局" in message for message in parsed["warnings"]))
        self.assertTrue(any("变化图" in message for message in parsed["warnings"]))

    def test_white_to_play_inferred_from_actual_move(self):
        parsed = parse_sgf("(;SZ[9]RU[AGA]KM[0];W[aa];B[bb])")
        self.assertEqual(parsed["initial_player"], "W")
        self.assertEqual(parsed["rules"], "aga")

    def test_missing_fields_are_explicit(self):
        parsed = parse_sgf("(;B[aa])")
        self.assertEqual(parsed["size"], 19)
        self.assertGreaterEqual(len(parsed["warnings"]), 3)

    def test_non_half_point_komi_is_not_silently_converted(self):
        with self.assertRaisesRegex(SgfError, "不会自动换算"):
            parse_sgf("(;SZ[19]RU[Chinese]KM[3.75];B[aa])")

    def test_illegal_sgf_game_rejected(self):
        for source in ("(;SZ[9];B[aa];W[aa])", "(;SZ[9];B[aa];B[bb])"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                parse_sgf(source)

    def test_unsupported_or_ambiguous_sgf_rejected(self):
        sources = [
            "(;SZ[9:13])", "(;GM[2]SZ[9])", "(;SZ[9]RU[New Zealand])",
            "(;SZ[9]HA[2])", "(;SZ[9]AB[aa]AW[aa])", "(;SZ[9]AB[aa][aa])",
            "(;SZ[9];B[aa];AB[bb])", "(;SZ[9];B[aa];PL[B])", "(;SZ[9];B[aa];KM[0])",
            "(;SZ[9];B[aa]W[bb])", "(;SZ[9]AB[aa]B[bb])", "(;SZ[9]SZ[13])",
            "(;SZ[9];B[zz])", "(;SZ[9]KM[NaN])", "(;SZ[9]KM[999])", "(;SZ[9]HA[1])",
        ]
        for source in sources:
            with self.subTest(source=source), self.assertRaises(ValueError):
                parse_sgf(source)

    def test_malformed_sgf_and_bounds(self):
        for source in ("", "   ", "\ufeff", "garbage", "()", "(;SZ[9]", "(;SZ[9];B[aa]C[unclosed)", "(;SZ[9])trailing"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                parse_sgf(source)
        with self.assertRaises(ValueError):
            parse_sgf("(;C[" + "一" * 90000 + "])")
        with self.assertRaises(ValueError):
            parse_sgf("(;" * 65 + ")" * 65)

    def test_annotations_do_not_turn_into_moves(self):
        parsed = parse_sgf("(;SZ[9]KM[7.5]RU[Chinese]C[起点];B[aa]TR[aa];C[记住先想];W[bb])")
        self.assertEqual(len(parsed["moves"]), 2)
        self.assertTrue(any("图形标记" in message for message in parsed["warnings"]))
        self.assertEqual(parse_sgf(export_sgf(parsed))["sgf_root_comment"], "起点")


if __name__ == "__main__":
    unittest.main()
