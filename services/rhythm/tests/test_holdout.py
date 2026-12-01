import csv

import pytest

from eval.run_holdout import (
    ContaminatedHoldoutError,
    ManifestRow,
    load_manifest,
    refuse_contaminated,
    score_holdout,
)


def _write(path, rows: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle, fieldnames=["path", "slug", "trueBpm", "trueMeter", "licence", "sourceUrl"]
        )
        writer.writeheader()
        writer.writerows(rows)


def test_manifest_round_trips(tmp_path) -> None:
    manifest = tmp_path / "m.csv"
    _write(
        manifest,
        [
            {
                "path": "amapiano/01.wav",
                "slug": "amapiano",
                "trueBpm": "112",
                "trueMeter": "4/4",
                "licence": "CC-BY-4.0",
                "sourceUrl": "https://example.org/1",
            }
        ],
    )
    rows = load_manifest(manifest)
    assert rows == [
        ManifestRow(
            "amapiano/01.wav", "amapiano", 112.0, "4/4", "CC-BY-4.0", "https://example.org/1"
        )
    ], (
        "load_manifest did not round-trip the row unchanged; a silent field drop or "
        "coercion here (e.g. trueBpm read as a string instead of a float) would corrupt "
        "every downstream tempo/meter/label comparison the eval report is built from"
    )


def test_manifest_rejects_a_row_without_a_licence(tmp_path) -> None:
    manifest = tmp_path / "m.csv"
    _write(
        manifest,
        [
            {
                "path": "x.wav",
                "slug": "samba",
                "trueBpm": "100",
                "trueMeter": "2/4",
                "licence": "",
                "sourceUrl": "https://example.org/2",
            }
        ],
    )
    with pytest.raises(ValueError, match="licence"):
        load_manifest(manifest)


def test_scoring_counts_tempo_within_two_bpm_after_octave_resolution() -> None:
    measured = [
        {
            "slug": "samba",
            "trueBpm": 100.0,
            "bpm": 100.8,
            "trueMeter": "2/4",
            "meter": "2/4",
            "label": "samba",
        },
        {
            "slug": "samba",
            "trueBpm": 100.0,
            "bpm": 50.2,
            "trueMeter": "2/4",
            "meter": "2/4",
            "label": "samba",
        },
        {
            "slug": "gnawa",
            "trueBpm": 110.0,
            "bpm": 128.0,
            "trueMeter": "6/8",
            "meter": "4/4",
            "label": "samba",
        },
    ]
    report = score_holdout(measured)
    assert report["tempoAccuracy"] == pytest.approx(2 / 3), (
        "tempoAccuracy is the number Plan 1a's acceptance gate reads directly (>=85% "
        "within 2 BPM after octave resolution); a scoring bug here would misreport the "
        "analyzer's real tempo accuracy rather than flagging a genuinely underperforming model"
    )
    assert report["meterAccuracy"] == pytest.approx(2 / 3), (
        "meterAccuracy is the number Plan 1a's acceptance gate reads directly (>=80% exact "
        "match); a scoring bug here would misreport the analyzer's real meter accuracy rather "
        "than flagging a genuinely underperforming model"
    )


def test_scoring_reports_label_agreement_over_the_named_classes() -> None:
    measured = [
        {
            "slug": "samba",
            "trueBpm": 100.0,
            "bpm": 100.0,
            "trueMeter": "2/4",
            "meter": "2/4",
            "label": "samba",
        },
        {
            "slug": "gnawa",
            "trueBpm": 110.0,
            "bpm": 110.0,
            "trueMeter": "6/8",
            "meter": "6/8",
            "label": "gnawa",
        },
    ]
    assert score_holdout(measured)["labelAgreementWithSourceTags"] == pytest.approx(1.0), (
        "every prediction here matches its true class exactly, so the agreement "
        "figure must read 1.0; "
        "anything less means the F1 computation itself is wrong, not that the classifier "
        "underperformed, and that distinction is what a reader of the acceptance report needs"
    )


def test_scoring_handles_an_unnamed_prediction() -> None:
    measured = [
        {
            "slug": "samba",
            "trueBpm": 100.0,
            "bpm": 100.0,
            "trueMeter": "2/4",
            "meter": "2/4",
            "label": None,
        },
    ]
    assert score_holdout(measured)["labelAgreementWithSourceTags"] == pytest.approx(0.0), (
        "an unnamed (None) prediction must count as a miss against its true class, not be "
        "dropped from the computation -- silently dropping it would inflate the reported "
        "macro-F1 above the classifier's real, lower accuracy"
    )


def _v2_head(card: dict) -> object:
    from rhythm.head import RhythmHead, Thresholds

    return RhythmHead(
        pipeline=None,
        classes=["samba"],
        feature_version="rf@test",
        feature_blocks=["rhythm"],
        feature_dim=1,
        thresholds=Thresholds(min_score=1.01, min_margin=0.1),
        ood=None,
        calibrated=False,
        assert_names=False,
        class_groups={},
        card=card,
    )


def test_a_head_trained_on_this_corpus_is_never_scored_on_it() -> None:
    with pytest.raises(ContaminatedHoldoutError, match="own training data"):
        refuse_contaminated(_v2_head({"trainedOn": 23, "labelPolicy": "unverified"}))


def test_zero_shot_and_heads_from_elsewhere_may_be_scored() -> None:
    from rhythm.head import LegacyHead

    refuse_contaminated(None)
    refuse_contaminated(LegacyHead(pipeline=None))
    refuse_contaminated(_v2_head({}))
