//! JSON <-> script values. The bridge speaks `serde_json::Value` on the Rust
//! side (typed through serde) and `HostValue` at the script boundary.

use gpui_shell::HostValue;
use serde_json::Value;

/// A JSON value as the script sees it.
pub fn to_host(v: &Value) -> HostValue {
    match v {
        Value::Null => HostValue::Null,
        Value::Bool(b) => HostValue::Bool(*b),
        Value::Number(n) => HostValue::Number(n.as_f64().unwrap_or_default()),
        Value::String(s) => HostValue::Str(s.clone()),
        Value::Array(a) => HostValue::Array(a.iter().map(to_host).collect()),
        Value::Object(o) => HostValue::Object(o.iter().map(|(k, v)| (k.clone(), to_host(v))).collect()),
    }
}

/// A script value as JSON. Whole numbers come back as integers, so
/// `{ "n": 3 }` deserializes into a `usize` field.
pub fn to_json(v: &HostValue) -> Value {
    match v {
        HostValue::Null => Value::Null,
        HostValue::Bool(b) => Value::Bool(*b),
        HostValue::Number(n) => {
            if n.fract() == 0.0 && n.abs() < 9.0e15 {
                Value::from(*n as i64)
            } else {
                serde_json::Number::from_f64(*n).map(Value::Number).unwrap_or(Value::Null)
            }
        }
        HostValue::Str(s) => Value::String(s.clone()),
        HostValue::Array(a) => Value::Array(a.iter().map(to_json).collect()),
        HostValue::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), to_json(v))).collect()),
    }
}

/// `#rrggbbaa` for a colour (what the script's style methods take).
pub fn hex(c: gpui_kit::Hsla) -> String {
    let c = c.to_rgb();
    let b = |x: f32| (x.clamp(0., 1.) * 255.).round() as u8;
    format!("#{:02x}{:02x}{:02x}{:02x}", b(c.r), b(c.g), b(c.b), b(c.a))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_round_trips_through_script_values() {
        let v = serde_json::json!({ "a": [1, 2.5, "x", null, true], "b": { "c": -3 } });
        assert_eq!(to_json(&to_host(&v)), v);
    }

    #[test]
    fn colours_are_hex_with_alpha() {
        assert_eq!(hex(gpui_kit::rgba(0x11223380).into()), "#11223380");
    }
}
