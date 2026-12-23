# Model architecture diagrams from code

How to draw the inside of a model (`nn-architecture`) by **reading** the
code. Never run, import, train or install anything to find a shape or a count: no `python`, no
`torchinfo`, no notebook execution. What the code does not tell stays `null` ("unknown").

File: `diagrams/model-<name>.cosmo.json`, one file per model (`model-encoder`, `model-churn`).
Set `meta.sources` to the files you read and `data.code` on the main layers and blocks to the
file that defines them, so Cosmo flags the diagram when that code changes.

## The format

23. **Model architecture (`nn-architecture`, file `diagrams/model-<name>.cosmo.json`, owner
    cosmo-architecture):** the inside of one
    trained model, drawn top to bottom from the input to the output.
    - `layer`: one layer, operation or pipeline step. `data.layer` is its type as the framework
      names it (`"Conv2d"`, `"Dense"`, `"MultiheadAttention"`, `"Add"`, `"StandardScaler"`; a
      custom module keeps its class name), `label` its name in the code (`"conv1"`,
      `"encoder.layers.0.self_attn"`). `data.params` holds the key hyper-parameters as written
      (`{"out_channels": 64, "kernel_size": 3, "stride": 2}`), scalars only — write a tuple as a
      string (`"(3, 3)"`). `data.outShape` is the output shape with the batch as `B` (PyTorch) or
      `None` (Keras): `"[B, 64, 56, 56]"`, `"(None, 128)"`. `data.paramCount` is the number of
      parameters of that layer. Start with an `Input` layer and end with the layer that produces
      the model's output.
    - `block`: a group of layers stacked `data.repeat` times (a ResNet stage, a Transformer
      encoder layer ×12). As a frame it lists its layers in `data.contains` and they are drawn
      once; `data.paramCount` is then the count of **one** repetition. A `block` without
      `data.contains` is drawn collapsed, as one box (use it for big models: a 24-layer
      Transformer is one `TransformerEncoderLayer` block with `"repeat": 24`). `data.repeat` is a
      whole number, or the configuration's name (`"num_layers"`, `"N"`) when the code reads it
      from configuration.
    - Edges: `forward` is the main path of the tensor (the order `forward()` / the functional API
      calls the layers); `skip` is a residual / skip connection, from the layer whose output is
      added (for a repeated block: the layer just before the block) to the `Add` / `Concat`
      layer that merges it; `attention` is a link that feeds keys / values from elsewhere (the
      encoder output into a decoder's cross-attention). An edge `label` may name the tensor or
      its shape. Edges connect layers, never a `block` frame.
    - The top-level `model` object summarises the model: `tech` (framework: `"PyTorch"`,
      `"Keras"`, `"TensorFlow"`, `"JAX"`, `"Flax"`, `"scikit-learn"`; Cosmo shows its logo),
      `task`, `inputShape`, `outputShape`, `totalParams`, `trainableParams`, `flops` and `source`
      (`code`: read from the code; `summary`: from a pasted torchinfo / `model.summary()` text;
      `design`: planned, not coded yet).
    - **Never guess.** Write a shape or a count only when it follows from the code (the
      constructor arguments and the input shape the code states) or from a summary the user gave.
      Otherwise write `null`, which Cosmo shows as "unknown" — a wrong number is worse than an
      unknown one. Leave out what does not apply (`paramCount` of a scikit-learn step).
    - **Classic ML pipelines** use the same kind: every step of a scikit-learn `Pipeline` is a
      `layer` (`data.layer` = estimator / transformer class, `data.params` = its key
      hyper-parameters, `label` = the step name); a `ColumnTransformer` or `FeatureUnion` is a
      `block` frame whose branches run in parallel (each branch a `layer`, or a nested `block`
      with `data.layer` `"Pipeline"`, with its columns in `data.params.columns`); `forward` edges
      fan out from the input to the branches and join at the next step.
    - Positions: omit them (rule 2); Cosmo lays the layers out top to bottom with residual links
      curving beside them. At most ~40 boxes: collapse repeated blocks rather than drawing every
      repetition.

## 1. Find the model

| framework | look for |
|---|---|
| PyTorch | `class X(nn.Module)` with `__init__` and `forward`; `nn.Sequential(...)`; `torchvision.models.*` / `timm.create_model` (a pretrained backbone: one collapsed `block`, `data.layer` = its name) |
| Keras / TensorFlow | `keras.Sequential([...])`, the functional API (`inputs = keras.Input(...)`, `x = layers.Dense(...)(x)`, `keras.Model(inputs, outputs)`), subclassed `keras.Model` with `call()` |
| JAX / Flax | `class X(nn.Module)` with `@nn.compact def __call__` (Flax linen) or `setup()`; `nnx.Module` with `__init__` / `__call__`; Haiku `hk.Module` / `hk.transform` |
| scikit-learn | `Pipeline([...])`, `make_pipeline(...)`, `ColumnTransformer([...])`, `make_column_transformer`, `FeatureUnion`; the final estimator (`LogisticRegression`, `RandomForestClassifier`, `XGBClassifier`…) |
| Hugging Face | `AutoModel.from_pretrained("…")`, `*Config(num_hidden_layers=…, hidden_size=…)`: the architecture comes from the config — draw embeddings, one collapsed encoder/decoder `block` with `"repeat"` = `num_hidden_layers`, and the head |

Several models (an encoder and a classifier head trained separately, a GAN's generator and
discriminator): one file each, linked in `description`.

## 2. Layers and their order

- **The order is the call order, not the declaration order.** In PyTorch read `forward()`: every
  `self.x(...)` call is a `forward` edge from the tensor it takes to the layer. Functional calls
  (`F.relu`, `torch.cat`, `x + identity`, `x.flatten(1)`) are layers too (`ReLU`, `Concat`,
  `Add`, `Flatten`) with `label` as written. In Keras functional code follow the variables; in a
  `Sequential` the list order; in Flax `__call__`.
- `label` = the attribute or variable name (`conv1`, `self.encoder.layers`), `data.layer` = the
  class (`Conv2d`, `Dense`). Strip the module path (`nn.`, `layers.`).
- `data.params`: the constructor arguments that shape the layer (channels / units / features,
  kernel, stride, padding, heads, hidden size, dropout rate, activation), keyword names as in the
  code; positional arguments get the parameter's documented name (`nn.Conv2d(3, 64, 7, 2, 3)` →
  `in_channels 3, out_channels 64, kernel_size 7, stride 2, padding 3`). Values from
  configuration stay symbolic (`"hidden_size": "cfg.d_model"`) unless the config file in the
  workspace gives the number.
- A loop or a `ModuleList` / `nn.Sequential(*[Block() for _ in range(n)])` is one `block` with
  `"repeat": n` (the number, or its config name). Draw its layers once inside it (frame) or
  collapse it (no `data.contains`) when it is big or standard.
- A residual `out = out + identity` / `x = x + self.attn(x)` is an `Add` layer with a `skip` edge
  from the layer that produced `identity` / the block input. `torch.cat([a, b])` /
  `layers.Concatenate()([a, b])` is a `Concat` with two incoming edges (`skip` when one input
  jumps over layers, as in U-Net or DenseNet). Cross-attention that reads the encoder output is an
  `attention` edge into the decoder's attention layer.
- Branches (Inception, multi-input / multi-output Keras models, ColumnTransformer) fan out with
  several `forward` edges from one layer and join at the merge.

## 3. Shapes and parameter counts (only when derivable)

Write a value only when the code fixes it; batch dimension as `B` (PyTorch, JAX) or `None`
(Keras). The input shape must be stated somewhere in the workspace (an `Input(shape=…)`, a
`torch.randn(1, 3, 224, 224)` example, a dataset transform `Resize(224)`, docs); otherwise every
spatial size is `null` while channel counts can still be known (write `"[B, 64, ?, ?]"` only if
you prefer a partial shape to `null`; never invent the missing numbers).

| layer | output | parameters |
|---|---|---|
| `Conv2d(cin, cout, k, s, p, d=1, groups=g, bias)` | `H' = ⌊(H + 2p − d(k−1) − 1)/s⌋ + 1` | `cout·cin/g·k·k (+ cout if bias)` |
| `Conv1d` / `Conv3d` | same per spatial axis | `cout·cin/g·∏k (+ cout)` |
| Keras `Conv2D(filters, k, strides, padding="valid"/"same")` | valid: `⌊(H − k)/s⌋ + 1`; same: `⌈H/s⌉` | `filters·cin·k·k (+ filters)` |
| `Linear(in, out)` / `Dense(units)` | last axis → out / units | `in·out (+ out)` |
| `BatchNorm*(C)` / Keras `BatchNormalization` | unchanged | PyTorch `2C` trainable (running mean / var are buffers, not parameters); Keras `4C` total, `2C` trainable |
| `LayerNorm(d)` | unchanged | `2d` (with affine / bias) |
| `Embedding(V, d)` | `[B, T] → [B, T, d]` | `V·d` |
| `LSTM(in, h, layers=L, bidirectional=b)` | `[B, T, h·(2 if b)]` | per layer and direction `4(in·h + h·h + 2h)` (PyTorch, two bias vectors; Keras one: `4(in·h + h·h + h)`); layers after the first take `h·(2 if b)` as `in` |
| `GRU` | like LSTM | factor 3 instead of 4 (PyTorch); Keras `reset_after=True`: `3(in·h + h·h + 2h)` |
| `MultiheadAttention(E, heads)` | unchanged | `4E² + 4E` (q, k, v, out projections with bias) |
| `MaxPool / AvgPool(k, s, p)` | conv formula with `d = 1` | 0 |
| `AdaptiveAvgPool2d(n)` / `GlobalAveragePooling2D` | `[B, C, n, n]` / `(None, C)` | 0 |
| `ReLU`, `GELU`, `Dropout`, `Flatten`, `Add`, `Concat`, `Softmax`, `Reshape` | as the operation says | 0 |

A `block`'s `paramCount` is one repetition. `model.totalParams` is the sum of all layers (blocks
× repeat); write it only when every layer's count is known, else `null`. `flops` only when the
user gave it or a summary states it (torchinfo "Total mult-adds"). Leave `paramCount` out for
scikit-learn steps (their "parameters" are learned per dataset) and their `outShape` unless the
column count is fixed in the code.

## 4. From a pasted summary

When the user pastes `torchinfo.summary(...)`, `torchsummary.summary(...)` or Keras
`model.summary()` output (or the diagram editor already imported it), take the output shapes, parameter counts and totals from it
(`model.source: "summary"`), the order and the hyper-parameters from the code, and add the
`skip` / `attention` edges the summary cannot show (Keras' "Connected to" column does show them).
Rows of the same repeated module become one `block` with `repeat`. If the summary and the code
disagree, the summary was made from other code: say so in `description` and ask the user.

## 5. Reverse engineering (cosmo-analyze) and design (cosmo-architecture)

- cosmo-analyze: one `model-*` diagram per model class that is trained or served in the
  repository (skip test fixtures and tiny helper modules); `source: "code"`; link it from the
  ML system's high-level / DFD view (`data.code` of the `model` / `training` node names the same
  file).
- cosmo-architecture (project type `ml-model`): when the model is designed before it is coded,
  `source: "design"`, shapes from the requirements (input resolution, number of classes), counts
  only when computed from the table above. Record the architecture choice (ResNet vs ViT,
  gradient boosting vs logistic regression) in an ADR in `docs/architecture.md`.
