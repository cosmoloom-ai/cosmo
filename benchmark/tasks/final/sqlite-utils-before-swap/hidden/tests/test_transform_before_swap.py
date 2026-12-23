# The first two tests come from sqlite-utils (Apache License 2.0, Copyright Simon Willison),
# commit 2bac6c7f851a4d4fb99819faf5c2c6b47d45be88. The others were written for this benchmark.
import inspect
from pathlib import Path

import pytest


@pytest.mark.parametrize("keep_table", [None, "backup"])
def test_transform_before_swap(fresh_db, keep_table):
    people = fresh_db.table('my "people"')
    person = {"id": 1, "first": "Cleo", "last": "Smith"}
    people.insert(person, pk="id")
    calls = []

    def combine_names(original, replacement):
        calls.append(original)
        old = fresh_db.table(original).get(1)
        new = fresh_db.table(replacement)
        assert new.get(1) == {"id": 1, "name": "Cleo"}
        new.update(1, {"name": old["first"] + " " + old["last"]})

    people.transform(
        rename={"first": "name"},
        drop={"last"},
        keep_table=keep_table,
        before_swap=combine_names,
    )
    assert calls == [people.name]
    assert people.get(1) == {"id": 1, "name": "Cleo Smith"}
    if keep_table:
        assert fresh_db.table(keep_table).get(1) == person


def test_transform_before_swap_rollback(fresh_db):
    fresh_db.execute("PRAGMA foreign_keys=ON")
    dogs = fresh_db.table("dogs").insert({"id": 1, "age": "05"}, pk="id")
    schema = dogs.schema

    def reject(original, replacement):
        assert fresh_db.table(replacement).get(1)["age"] == 5
        fresh_db.table("audit").insert({"table_name": original})
        raise ValueError("Lost leading zero")

    with pytest.raises(ValueError, match="Lost leading zero"):
        dogs.transform(types={"age": int}, before_swap=reject)
    assert fresh_db.table_names() == ["dogs"]
    assert dogs.schema == schema
    assert dogs.get(1)["age"] == "05"
    assert fresh_db.execute("PRAGMA foreign_keys").fetchone()[0] == 1


def test_all_rows_are_there_and_the_result_is_ignored(fresh_db):
    dogs = fresh_db.table("dogs")
    dogs.insert_all(({"id": i, "age": str(i)} for i in range(250)), pk="id")
    seen = []

    def look(original, replacement):
        assert isinstance(original, str) and isinstance(replacement, str)
        assert original == "dogs" and replacement != "dogs"
        seen.append((fresh_db.table(original).count, fresh_db.table(replacement).count))
        return False

    dogs.transform(types={"age": int}, before_swap=look)
    assert seen == [(250, 250)]
    assert dogs.count == 250
    assert dogs.columns_dict["age"] is int


def test_indexes_and_names_after_the_swap(fresh_db):
    dogs = fresh_db.table("dogs").insert({"id": 1, "name": "Cleo", "age": 5}, pk="id")
    dogs.create_index(["name"])
    dogs.transform(
        drop={"age"},
        before_swap=lambda original, replacement: fresh_db.table(replacement).insert(
            {"id": 2, "name": "Pancakes"}
        ),
    )
    assert fresh_db.table_names() == ["dogs"]
    assert [index.columns for index in dogs.indexes] == [["name"]]
    assert list(dogs.rows) == [{"id": 1, "name": "Cleo"}, {"id": 2, "name": "Pancakes"}]


def test_rollback_keeps_an_outer_transaction_usable(fresh_db):
    dogs = fresh_db.table("dogs").insert({"id": 1, "age": "5"}, pk="id")

    def reject(original, replacement):
        fresh_db.table(original).insert({"id": 3, "age": "9"})
        raise KeyError("no")

    with fresh_db.atomic():
        dogs.insert({"id": 2, "age": "6"})
        with pytest.raises(KeyError):
            dogs.transform(types={"age": int}, before_swap=reject)
    assert list(dogs.rows) == [{"id": 1, "age": "5"}, {"id": 2, "age": "6"}]


def test_documented(fresh_db):
    table = fresh_db.table("dogs")
    assert "before_swap" in inspect.signature(table.transform).parameters
    assert "before_swap" in table.transform.__doc__
    docs = Path(__file__).parent.parent / "docs" / "python-api.rst"
    assert "before_swap" in docs.read_text("utf-8")
