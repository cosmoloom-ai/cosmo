Typer uses Pydantic to convert the values of CLI parameters, but it ignores Pydantic metadata that people put into `Annotated`. In

```python
@app.command()
def main(
    seat: PositiveInt,
    row: Annotated[str, typer.Option(), AfterValidator(str.upper)] = "A",
): ...
```

a seat of `0` is accepted and the row is not turned into upper case. Please make Typer honour this metadata.

- Constraints (`Field(gt=0)`, `PositiveInt`, ...) and validators (`AfterValidator`, ...) beside `typer.Option()` or `typer.Argument()`, or in a type like `PositiveInt` that has them itself, are applied to the value. What Pydantic reports is shown as the usual usage error (exit code 2, "Invalid value for ...") with Pydantic's own message, for example `Input should be greater than 0`.
- The limits of Typer itself (`min`, `max`) and those of the metadata hold together: with `Field(gt=0, le=20)` and `typer.Option(max=10)` a value of 0 is refused as not greater than 0 and 11 as not `less than or equal to 10`.
- Each validator runs exactly once for a value, also when the value comes from a prompt. A value from a prompt is validated as well.
- Boolean flags are validated too, given on the command line or answered in a prompt: with `Annotated[bool, typer.Option(prompt=True), AfterValidator(operator.not_)]`, `--enabled` gives `False`.
- It also works inside `list[...]`, `tuple[...]` and `... | None`: `list[PositiveInt]`, `tuple[str, PositiveInt]`, `tuple[PositiveInt, typer.FileText]`, `PositiveInt | None`. In `--help` these are shown by their plain types as before: `<list[int]>`, `<str,int>`, `<int>`.
- Parameters without such metadata behave as they do now.

Document it in `docs/tutorial/parameter-types/index.md` with a section and an example `docs_src/parameter_types/index/tutorial002.py`: an `app` with the command above, which prints `Row B, seat 2` for `2 --row b`.

The dependencies are installed in `.venv`. `TERMINAL_WIDTH=3000 .venv/bin/python -m pytest -n 4 tests` runs the tests.
