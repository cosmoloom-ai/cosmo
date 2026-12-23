Today the label column of a table is either detected or set with `label_column` in the configuration. I want people with the right permission to be able to save it while Datasette is running, through the API. The dialog for it comes later; this change brings the storage, the Python and JSON API and the data the dialog will need.

**Storage**
- Saved labels are kept in Datasette's internal database, in a new table `label_columns` with the columns `database_name`, `resource_name` and `label_column` (all required text, the first two are the primary key). It is created by a new internal migration `0003_label_columns`.
- They survive a restart when the internal database is a file.

**Python API** (documented in `docs/internals.rst`)
- `await datasette.set_label_column(database, table, label_column)` saves a label: a column name, a label template such as `"{app_label}: {model}"` or a list of column names, everything that `label_column` in the configuration accepts. Column names are saved as the table spells them and a list is saved as the template it stands for. `None` removes the saved label. What cannot be used for the table raises `LabelTemplateError`; for a table that does not exist the message is `Table not found: <table>`.
- `await datasette.get_label_column(database, table)` returns what is saved, or `None`.
- A saved label takes priority over the configured one, and that over the detected one, wherever Datasette uses labels. `db.table_label(table)` returns it with the source `"saved"`; `db.detected_label_column(table)` is not affected by it.
- A saved label that names a column the table no longer has is ignored, with the same warning in the log as for a configured one, but saying `saved` where that says `configured`.

**Permission** (documented in `docs/authentication.rst`)
- A new action `set-label-column` (abbreviation `slc`) on tables.

**JSON API** (documented in `docs/json_api.rst`)
- `POST /<database>/<table>/-/set-label-column` with `{"label_column": ...}` saves the label, `null` removes it. The answer is

  ```json
  {
    "ok": true,
    "database": "data",
    "table": "django_content_type",
    "label_column": "{app_label}: {model}",
    "label": {
      "label_column": null,
      "label_template": "{app_label}: {model}",
      "columns": ["app_label", "model"],
      "source": "saved"
    }
  }
  ```

  where the outer `label_column` is what is saved now and `label` is the label the table uses now, in the form Datasette already uses for label information, or `null` if it has none.
- Errors have the standard format. 403 without the permission, 404 for a table that does not exist, 400 otherwise: `JSON must be a dictionary`, `"label_column" is required`, `Invalid parameter: "x"` for any other key, `A label column can only be set for a table` for a view, and the message of the `LabelTemplateError` for a label that cannot be used.
- A new extra for table pages, `?_extra=set_label_column_ui`, gives the coming dialog what it needs. It is `null` for views and for actors without the permission, otherwise an object with
  - `path`: the path to post to,
  - `saved`, `configured`, `detected`: the saved label, the `label_column` of the configuration and the detected column, each `null` if there is none,
  - `default`: label information for the label the table would use if none were saved,
  - `current`: label information for the label in use,
  - `columns`: the names of the table's columns, without hidden ones.

The dependencies are installed in `.venv`. `.venv/bin/python -m pytest -n 4` runs the tests.
