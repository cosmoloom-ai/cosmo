Please add an option `before_swap=` to `table.transform()` in the Python API.

`transform()` builds a replacement table, copies all rows into it, then drops the original table (or renames it, with `keep_table=`) and gives the replacement its name. I want to be able to look at the replacement table, or change it, before that swap happens.

- `before_swap=` takes a function. It is called exactly once, after all rows were copied and before the original table is dropped or renamed.
- It gets two strings: first the name of the original table, then the temporary name of the replacement table. Both can be passed to `db.table()` as they are, also when the table name has quotes or spaces in it. Both tables exist at that moment, and the function can read from both and write to the replacement; what it writes there is in the table afterwards.
- What the function returns is ignored.
- It runs inside the transaction of the transform. If it raises an exception, the whole transform is rolled back together with everything the function wrote through that connection, and the exception reaches the caller unchanged. The table, its schema and settings such as `PRAGMA foreign_keys` are then as they were before.
- Without the option nothing changes. `transform_sql()` does not get the option.

Document it in `docs/python-api.rst` where `transform()` is described, with a short example, and in the docstring.

The dependencies are installed in `.venv`. `.venv/bin/python -m pytest` runs the tests.
