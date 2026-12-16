"""Tests fuer den Pruefdienst, aus ``src/validate`` mit uv:

    uv run --locked python -m unittest -v test_service

Im Container mit dem installierten Paket:

    docker exec avefi_validate python -m unittest -v test_service

Bewusst mit ``unittest`` aus der Standardbibliothek: Das Abbild soll fuer die
Tests nichts nachinstallieren muessen.

Der Dienst gibt den Bericht von ``avefi_validate`` weiter. Geprueft wird
deshalb der Vertrag, den das Paket zusichert: Codes, Pointer, ``params`` und
Counts. Die Pointer-Formen kommen aus ``avefi_validate.report_surface()``,
nicht aus einer zweiten Liste, die auseinanderlaufen koennte.
"""

from __future__ import annotations

import copy
import json
import unittest

import service
from avefi_validate import PLACEHOLDER_ISSUER_ID, REPORT_CONTRACT_VERSION, report_surface

LOCAL = "avefi:LocalResource"

WORK = {
    "category": "avefi:WorkVariant",
    "type": "Monographic",
    "has_primary_title": {"type": "PreferredTitle", "has_name": "Die Bruecke"},
    "has_identifier": [{"category": LOCAL, "id": "w1"}],
}
MANIFESTATION = {
    "category": "avefi:Manifestation",
    "has_primary_title": {"type": "TitleProper", "has_name": "Die Bruecke"},
    "is_manifestation_of": [{"category": LOCAL, "id": "w1"}],
    "has_identifier": [{"category": LOCAL, "id": "m1"}],
}
ITEM = {
    "category": "avefi:Item",
    "has_primary_title": {"type": "TitleProper", "has_name": "Die Bruecke"},
    "is_item_of": {"category": LOCAL, "id": "m1"},
    "has_identifier": [{"category": LOCAL, "id": "i1"}],
}


def _local(identifier: str) -> dict:
    return {"category": LOCAL, "id": identifier}


def _analytic(identifier: str, parent: str | None = None) -> dict:
    record = copy.deepcopy(WORK)
    record["has_identifier"] = [_local(identifier)]
    record["type"] = "Analytic"
    if parent is not None:
        record["is_part_of"] = [_local(parent)]
    return record


def _record(**changes):
    record = copy.deepcopy(WORK)
    record.update(changes)
    return record


def _report(records, **options):
    raw = json.dumps(records, ensure_ascii=False).encode("utf-8")
    return service.report_from_bytes(raw, **options)


def _file(report):
    return report["files"][0]


def _codes(file_report):
    return [diagnostic["code"] for diagnostic in file_report["diagnostics"]]


def _diagnostic(file_report, code):
    return next(diagnostic for diagnostic in file_report["diagnostics"] if diagnostic["code"] == code)


def _pointer_matches(code: str, pointer: str | None) -> bool:
    """Compare a pointer against a shape published in the pinned surface."""
    shapes = report_surface()["pointers"].get(code, [])
    if not shapes:
        return True
    for shape in shapes:
        if shape == "<none>":
            if pointer is None:
                return True
            continue
        if pointer is None:
            continue
        expected = shape.strip("/").split("/")
        actual = pointer.strip("/").split("/")
        if len(expected) != len(actual):
            continue
        if all(want == "*" or want == got for want, got in zip(expected, actual)):
            return True
    return False


class Vertrag(unittest.TestCase):
    def test_traegt_version_schema_und_zahlen(self):
        report = _report([WORK, MANIFESTATION, ITEM])
        file_report = _file(report)

        self.assertIs(report["passed"], True)
        self.assertEqual(report["report"]["version"], REPORT_CONTRACT_VERSION)
        self.assertEqual(report["tool"]["name"], "avefi-validate")
        self.assertEqual(len(report["schema"]["sha256"]), 64)
        self.assertEqual(file_report["counts"], {
            "initial": 3, "remaining": 3, "invalid": 0, "dependants": 0,
        })
        self.assertEqual(file_report["path"], "avefi.v1.json")
        self.assertIs(file_report["rewritten"], False)

    def test_display_steht_neben_params_und_aendert_sie_nicht(self):
        record = _record(has_event=[{"category": "avefi:ProductionEvent", "has_date": "1930-13-45"}])
        file_report = _file(_report([record, MANIFESTATION, ITEM]))

        violation = _diagnostic(file_report, "schema.violation")
        self.assertEqual(set(violation["params"]), {"keyword", "expected"})
        self.assertEqual(violation["display"]["kind"], "anyOf")
        self.assertEqual(violation["display"]["field"], "has_event.0")

    def test_display_findet_das_unbekannte_feld_im_richtigen_zweig(self):
        record = _record(has_event=[{
            "category": "avefi:ProductionEvent",
            "has_date": "1930",
            "bogus": 1,
        }])
        diagnostic = {
            "code": "schema.violation",
            "record": "WorkVariant.w1",
            "pointer": "/has_event/0",
            "params": {"keyword": "additionalProperties", "expected": False},
        }

        display = service._schema_display(diagnostic, {"WorkVariant.w1": [record]})

        self.assertEqual(display["extra"], "bogus")
        self.assertNotIn("has_date", display["extra"])
        self.assertNotIn("category", display["extra"])

    def test_unbekannter_platzhalter_ist_kein_schemafehler(self):
        record = copy.deepcopy(WORK)
        record["described_by"] = [{
            "has_issuer_id": PLACEHOLDER_ISSUER_ID,
            "has_issuer_name": "Unspecified data provider",
            "has_source_key": ["k1"],
        }]
        rejected = _file(_report([record, MANIFESTATION, ITEM]))
        self.assertIn("issuer.placeholder", _codes(rejected))

        accepted = _file(_report([record, MANIFESTATION, ITEM], placeholder_issuer="accept"))
        self.assertNotIn("issuer.placeholder", _codes(accepted))
        self.assertIs(accepted["passed"], True)


class Regeln(unittest.TestCase):
    def test_datum_1930_13_45_ergibt_date_invalid(self):
        record = _record(has_event=[{"category": "avefi:ProductionEvent", "has_date": "1930-13-45"}])
        file_report = _file(_report([record, MANIFESTATION, ITEM]))

        self.assertIs(file_report["passed"], False)
        diagnostic = _diagnostic(file_report, "date.invalid")
        self.assertEqual(diagnostic["pointer"], "/has_event/0/has_date")
        self.assertEqual(diagnostic["params"]["date"], "1930-13-45")
        self.assertEqual(diagnostic["record"], "WorkVariant.w1")
        self.assertTrue(_pointer_matches("date.invalid", diagnostic["pointer"]))

        removed = {(entry["record"], entry["reason"]) for entry in file_report["removed"]}
        self.assertIn(("WorkVariant.w1", "record.invalid"), removed)
        self.assertIn(("Manifestation.m1", "record.depends_on_invalid"), removed)
        self.assertIn(("Item.i1", "record.depends_on_invalid"), removed)

    def test_zeitraum_ende_vor_beginn(self):
        record = _record(has_event=[{"category": "avefi:ProductionEvent", "has_date": "1990/1980"}])
        file_report = _file(_report([record, MANIFESTATION, ITEM]))

        diagnostic = _diagnostic(file_report, "date.period_order")
        self.assertEqual(diagnostic["params"], {"date": "1990/1980", "start": "1990", "end": "1980"})
        self.assertTrue(_pointer_matches("date.period_order", diagnostic["pointer"]))

    def test_zu_langer_titel(self):
        record = _record(has_primary_title={"type": "PreferredTitle", "has_name": "x" * 1000})
        diagnostic = _diagnostic(_file(_report([record, MANIFESTATION, ITEM])), "field.too_long")

        self.assertEqual(diagnostic["params"]["limit"], 250)
        self.assertEqual(diagnostic["params"]["length"], 1000)
        self.assertTrue(_pointer_matches("field.too_long", diagnostic["pointer"]))

    def test_leerer_name(self):
        record = _record(has_genre=[{"has_name": ""}])
        diagnostic = _diagnostic(_file(_report([record, MANIFESTATION, ITEM])), "name.empty")

        self.assertEqual(diagnostic["params"]["field"], "has_genre.has_name")

    def test_falscher_titeltyp_am_werk(self):
        record = _record(has_primary_title={"type": "TitleProper", "has_name": "Die Bruecke"})
        diagnostic = _diagnostic(_file(_report([record, MANIFESTATION, ITEM])), "title.primary_type")

        self.assertEqual(diagnostic["params"]["found"], "TitleProper")
        self.assertIn("PreferredTitle", diagnostic["params"]["allowed"])
        self.assertTrue(_pointer_matches("title.primary_type", diagnostic["pointer"]))

    def test_removed_ohne_pid(self):
        item = copy.deepcopy(ITEM)
        item["has_access_status"] = "Removed"
        diagnostic = _diagnostic(_file(_report([WORK, MANIFESTATION, item])), "access_status.removed_without_pid")

        self.assertEqual(diagnostic["params"], {"status": "Removed"})
        self.assertTrue(_pointer_matches("access_status.removed_without_pid", diagnostic["pointer"]))

    def test_fehlende_kennung(self):
        record = copy.deepcopy(WORK)
        del record["has_identifier"]
        diagnostic = _diagnostic(_file(_report([record, MANIFESTATION, ITEM])), "record.missing_identifier")

        self.assertEqual(diagnostic["record"], "WorkVariant")
        self.assertTrue(_pointer_matches("record.missing_identifier", diagnostic["pointer"]))

    def test_nicht_ladbarer_satz(self):
        file_report = _file(_report([
            {"category": "avefi:Unknown", "has_identifier": []},
            WORK, MANIFESTATION, ITEM,
        ]))
        diagnostic = _diagnostic(file_report, "record.unparseable")

        self.assertEqual(diagnostic["record"], "item[0]")
        self.assertEqual(diagnostic["params"]["index"], 0)
        self.assertIsNone(diagnostic["pointer"])

    def test_doppelte_kennung(self):
        second = copy.deepcopy(WORK)
        second["has_primary_title"] = {"type": "PreferredTitle", "has_name": "Zweiter"}
        diagnostic = _diagnostic(
            _file(_report([WORK, second, MANIFESTATION, ITEM])), "identifier.duplicate")

        self.assertEqual(diagnostic["params"]["identifier"], "avefi:LocalResource.w1")
        self.assertTrue(_pointer_matches("identifier.duplicate", diagnostic["pointer"]))

    def test_verweis_ins_leere(self):
        manifestation = copy.deepcopy(MANIFESTATION)
        manifestation["is_manifestation_of"] = [_local("nope")]
        diagnostic = _diagnostic(_file(_report([WORK, manifestation, ITEM])), "reference.unresolved")

        self.assertEqual(diagnostic["params"]["reference"], "avefi:LocalResource.nope")
        self.assertIsNone(diagnostic["pointer"])

    def test_toter_verweis_wird_gestrichen(self):
        # Ein Verweis auf einen entfernten Satz faellt weg, weil ein gueltiger
        # Verweis bleibt; der Traeger bleibt bestehen. Das ist ein Hinweis.
        dead = copy.deepcopy(WORK)
        dead["has_identifier"] = [_local("dead")]
        dead["has_primary_title"] = {"type": "PreferredTitle", "has_name": ""}
        manifestation = copy.deepcopy(MANIFESTATION)
        manifestation["is_manifestation_of"] = [_local("dead"), _local("w1")]
        file_report = _file(_report([dead, WORK, manifestation, ITEM]))
        diagnostic = _diagnostic(file_report, "reference.pruned")

        self.assertEqual(diagnostic["severity"], "info")
        self.assertEqual(diagnostic["params"]["attribute"], "is_manifestation_of")
        self.assertEqual(diagnostic["params"]["reference"], "avefi:LocalResource.dead")
        self.assertTrue(_pointer_matches("reference.pruned", diagnostic["pointer"]))

    def test_zyklus(self):
        file_report = _file(_report([_analytic("w1", "w2"), _analytic("w2", "w1")]))
        diagnostic = _diagnostic(file_report, "reference.cycle")

        self.assertEqual(diagnostic["params"]["members"], ["WorkVariant.w1", "WorkVariant.w2"])
        self.assertEqual(diagnostic["params"]["relations"], ["is_part_of"])
        self.assertTrue(_pointer_matches("reference.cycle", diagnostic["pointer"]))

    def test_verwaist_und_abhaengig(self):
        # Ein Werk ohne Kinder ist verwaist; der Satz wird als invalid entfernt.
        lonely = _file(_report([copy.deepcopy(WORK)]))
        self.assertIn("record.dangling", _codes(lonely))
        self.assertIsNone(_diagnostic(lonely, "record.dangling")["pointer"])

        broken_item = copy.deepcopy(ITEM)
        broken_item["has_primary_title"] = {"type": "TitleProper", "has_name": ""}
        dependent = _file(_report([WORK, MANIFESTATION, broken_item]))
        diagnostic = _diagnostic(dependent, "record.depends_on_invalid")
        self.assertEqual(diagnostic["params"]["referrers"], ["Item.i1"])
        self.assertIsNone(diagnostic["pointer"])

    def test_analytisches_werk_ohne_elternteil(self):
        diagnostic = _diagnostic(
            _file(_report([_analytic("w1")])), "analytic.without_parent")

        self.assertEqual(diagnostic["params"]["identifier"], "w1")
        self.assertIsNone(diagnostic["params"]["parent"])
        self.assertTrue(_pointer_matches("analytic.without_parent", diagnostic["pointer"]))


class Kaputte_Eingabe(unittest.TestCase):
    def test_kaputtes_json(self):
        file_report = service.report_from_bytes(b"{not json")["files"][0]

        self.assertIs(file_report["passed"], False)
        diagnostic = _diagnostic(file_report, "file.invalid_json")
        self.assertIsNone(diagnostic["record"])
        self.assertIsNone(diagnostic["pointer"])

    def test_nicht_utf8(self):
        raw = b'[{"category":"avefi:WorkVariant","has_primary_title":{"has_name":"\xff"}}]'
        file_report = service.report_from_bytes(raw)["files"][0]

        self.assertIs(file_report["passed"], False)
        self.assertIn("file.unreadable", _codes(file_report))

    def test_koerpergrenze(self):
        import os
        old = os.environ.get("MAX_REPORT_BYTES")
        os.environ["MAX_REPORT_BYTES"] = "10"
        try:
            with self.assertRaises(service.HTTPException) as raised:
                service.reject_oversize(b"x" * 11)
            self.assertEqual(raised.exception.status_code, 413)
        finally:
            if old is None:
                del os.environ["MAX_REPORT_BYTES"]
            else:
                os.environ["MAX_REPORT_BYTES"] = old


class Koerpergrenze(unittest.IsolatedAsyncioTestCase):
    class Anfrage:
        headers: dict[str, str] = {}

        async def stream(self):
            yield b"123456"
            yield b"78901"

    async def test_bricht_beim_lesen_ab_statt_alles_zu_puffern(self):
        import os
        old = os.environ.get("MAX_REPORT_BYTES")
        os.environ["MAX_REPORT_BYTES"] = "10"
        try:
            with self.assertRaises(service.HTTPException) as raised:
                await service._read_report(self.Anfrage())
            self.assertEqual(raised.exception.status_code, 413)
        finally:
            if old is None:
                del os.environ["MAX_REPORT_BYTES"]
            else:
                os.environ["MAX_REPORT_BYTES"] = old


class Betrieb(unittest.TestCase):
    def test_health_nennt_vertrag_schema_und_engine(self):
        body = service.health()

        self.assertIs(body["ok"], True)
        self.assertEqual(body["reportContract"], REPORT_CONTRACT_VERSION)
        self.assertIn(body["engine"], ("rust", "python"))
        self.assertEqual(len(body["schema"]["sha256"]), 64)

    def test_kommandozeile_ist_die_abnahme(self):
        raw = json.dumps([WORK, MANIFESTATION, ITEM]).encode("utf-8")
        result = service.cli_report(raw)

        self.assertIs(result["ok"], True)
        self.assertEqual(result["exitCode"], 0)
        self.assertEqual(json.loads(result["stdout"])["report"]["version"], REPORT_CONTRACT_VERSION)

    def test_kommandozeile_meldet_fehler_mit_exit_1(self):
        raw = json.dumps([WORK]).encode("utf-8")
        result = service.cli_report(raw)

        self.assertIs(result["ok"], False)
        self.assertEqual(result["exitCode"], 1)
