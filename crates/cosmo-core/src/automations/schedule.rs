//! When an automation runs: schedules. A
//! schedule is an RRULE (`FREQ=HOURLY|DAILY|WEEKLY` with `BYDAY` (weekly),
//! `BYHOUR` (daily, weekly) and `BYMINUTE`; other parts are refused) or a
//! five-field cron expression. Hours and days are read on the automation's
//! time zone (an IANA name; empty: this computer's).
//!
//! Fixed times resolve as RFC 5545 says: a time a
//! spring-forward skips fires the gap's length later, a time a fall-back
//! repeats fires once, on its first pass. Hourly rules and cron expressions
//! with `*` in the minute or hour walk absolute minutes instead.
//!
//! Times are Unix seconds.

use jiff::civil::{Date, DateTime};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime};

/// Valid cron expressions like Feb 29 can wait 8 years across non-leap centuries.
const SCAN_DAYS: i64 = 9 * 366;
const DAY_CODES: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WEEKDAYS: [u8; 5] = [1, 2, 3, 4, 5];
const MAX_EXPRESSION_BYTES: usize = 2 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Freq {
    Hourly,
    Daily,
    Weekly,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rrule {
    pub freq: Freq,
    /// Days of the week, 0 = Sunday (weekly only).
    pub by_day: Vec<u8>,
    pub by_hour: u8,
    pub by_minute: u8,
}

/// A cron expression's fields as bit sets.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cron {
    minutes: u64,
    hours: u32,
    days_of_month: u32,
    months: u16,
    days_of_week: u8,
    dom_restricted: bool,
    dow_restricted: bool,
    /// No `*` term in the minute or hour: each time names one wall-clock moment.
    fixed_time: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Schedule {
    Rrule(Rrule),
    Cron(Cron),
}

/// The presets of the schedule picker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    Hourly,
    Daily,
    Weekdays,
    Weekly,
}

impl Preset {
    pub const ALL: [Preset; 4] = [Preset::Hourly, Preset::Daily, Preset::Weekdays, Preset::Weekly];

    pub fn parse(s: &str) -> Option<Preset> {
        match s.trim().to_ascii_lowercase().as_str() {
            "hourly" => Some(Preset::Hourly),
            "daily" => Some(Preset::Daily),
            "weekdays" => Some(Preset::Weekdays),
            "weekly" => Some(Preset::Weekly),
            _ => None,
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Preset::Hourly => "hourly",
            Preset::Daily => "daily",
            Preset::Weekdays => "weekdays",
            Preset::Weekly => "weekly",
        }
    }
}

/// A schedule in words, without a language: the app and the CLI word it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Describe {
    Hourly { minute: u8 },
    Daily { hour: u8, minute: u8 },
    Weekdays { hour: u8, minute: u8 },
    Weekly { hour: u8, minute: u8, day: u8 },
    /// No preset names it: shown as stored.
    Custom(String),
    Invalid,
}

/// The RRULE a preset stores.
pub fn build_rrule(preset: Preset, hour: u8, minute: u8, day: u8) -> String {
    let (hour, minute, day) = (hour.min(23), minute.min(59), day.min(6));
    match preset {
        Preset::Hourly => format!("FREQ=HOURLY;BYMINUTE={minute}"),
        Preset::Daily => format!("FREQ=DAILY;BYHOUR={hour};BYMINUTE={minute}"),
        Preset::Weekdays => format!("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR={hour};BYMINUTE={minute}"),
        Preset::Weekly => format!("FREQ=WEEKLY;BYDAY={};BYHOUR={hour};BYMINUTE={minute}", DAY_CODES[day as usize]),
    }
}

/// Parse a schedule as new input: an RRULE (it has `=`) or a cron
/// expression. Refuses one that can never run.
pub fn parse(text: &str) -> Result<Schedule, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("the schedule is empty".into());
    }
    if text.len() > MAX_EXPRESSION_BYTES {
        return Err("the schedule is too long".into());
    }
    let s = if text.contains('=') { Schedule::Rrule(parse_rrule(text)?) } else { Schedule::Cron(parse_cron(text)?) };
    if let Schedule::Cron(c) = &s
        && !cron_has_a_date(c)
    {
        return Err(format!("\"{text}\" never runs"));
    }
    Ok(s)
}

fn parse_rrule(text: &str) -> Result<Rrule, String> {
    let mut freq = None;
    let mut by_day: Option<Vec<u8>> = None;
    let mut by_hour: Option<u8> = None;
    let mut by_minute: Option<u8> = None;
    let mut parts: Vec<(String, String)> = vec![];
    for part in text.split(';').map(str::trim).filter(|p| !p.is_empty()) {
        let mut kv = part.splitn(2, '=');
        let (Some(k), Some(v)) = (kv.next(), kv.next()) else {
            return Err(format!("\"{part}\" is not KEY=VALUE"));
        };
        let (k, v) = (k.trim().to_ascii_uppercase(), v.trim().to_ascii_uppercase());
        if parts.iter().any(|(pk, _)| *pk == k) {
            return Err(format!("{k} is given twice"));
        }
        parts.push((k, v));
    }
    for (k, v) in &parts {
        match k.as_str() {
            "FREQ" => {
                freq = Some(match v.as_str() {
                    "HOURLY" => Freq::Hourly,
                    "DAILY" => Freq::Daily,
                    "WEEKLY" => Freq::Weekly,
                    _ => return Err(format!("FREQ={v} is not supported (HOURLY, DAILY or WEEKLY)")),
                })
            }
            "BYHOUR" => by_hour = Some(v.parse::<u8>().ok().filter(|h| *h <= 23).ok_or_else(|| format!("BYHOUR={v} is not an hour 0-23"))?),
            "BYMINUTE" => by_minute = Some(v.parse::<u8>().ok().filter(|m| *m <= 59).ok_or_else(|| format!("BYMINUTE={v} is not a minute 0-59"))?),
            "BYDAY" => {
                let mut days = vec![];
                for d in v.split(',').map(str::trim).filter(|d| !d.is_empty()) {
                    let ix = DAY_CODES.iter().position(|c| *c == d).ok_or_else(|| format!("BYDAY has an unknown day \"{d}\""))?;
                    if !days.contains(&(ix as u8)) {
                        days.push(ix as u8);
                    }
                }
                by_day = Some(days);
            }
            // Parts that match what the scheduler does anyway.
            "INTERVAL" if v == "1" => {}
            "BYSECOND" if v == "0" => {}
            "WKST" if DAY_CODES.contains(&v.as_str()) => {}
            _ => return Err(format!("{k}={v} is not supported")),
        }
    }
    let freq = freq.ok_or("the RRULE needs FREQ=HOURLY, DAILY or WEEKLY")?;
    match freq {
        Freq::Hourly if by_hour.is_some() || by_day.is_some() => return Err("FREQ=HOURLY takes only BYMINUTE".into()),
        Freq::Daily if by_day.is_some() => return Err("FREQ=DAILY takes BYHOUR and BYMINUTE".into()),
        Freq::Weekly if by_day.as_ref().is_none_or(Vec::is_empty) => return Err("FREQ=WEEKLY needs BYDAY".into()),
        _ => {}
    }
    let mut by_day = by_day.unwrap_or_default();
    by_day.sort_unstable();
    Ok(Rrule { freq, by_day, by_hour: by_hour.unwrap_or(9), by_minute: by_minute.unwrap_or(0) })
}

const MONTH_NAMES: [&str; 12] = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAY_NAMES: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/// One cron field as a bit set of its values (`*`, `a`, `a-b`, `*/n`,
/// `a-b/n`, `a/n`, lists; month and day names).
fn cron_field(value: &str, min: u32, max: u32, names: &[&str], name_base: u32, what: &str) -> Result<u64, String> {
    let num = |s: &str| -> Result<u32, String> {
        let up = s.to_ascii_uppercase();
        if let Some(i) = names.iter().position(|n| *n == up) {
            return Ok(i as u32 + name_base);
        }
        if !s.bytes().all(|b| b.is_ascii_digit()) || s.is_empty() {
            return Err(format!("\"{s}\" is not a {what}"));
        }
        let n: u32 = s.parse().map_err(|_| format!("\"{s}\" is not a {what}"))?;
        if n < min || n > max {
            return Err(format!("{what} {n} is outside {min}-{max}"));
        }
        Ok(n)
    };
    let mut bits = 0u64;
    for term in value.split(',') {
        if term.is_empty() {
            return Err(format!("the {what} field has an empty term"));
        }
        let (range, step) = match term.split_once('/') {
            Some((r, s)) => {
                let step: u32 = s.parse().map_err(|_| format!("\"{s}\" is not a step"))?;
                if step == 0 || step > max - min + 1 {
                    return Err(format!("step {step} does not fit the {what} field"));
                }
                (r, step)
            }
            None => (term, 1),
        };
        let (lo, hi) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            let (a, b) = (num(a)?, num(b)?);
            if a > b {
                return Err(format!("{what} range {a}-{b} runs backwards"));
            }
            (a, b)
        } else {
            let a = num(range)?;
            // `a/n` runs from a to the end of the field.
            (a, if term.contains('/') { max } else { a })
        };
        let mut v = lo;
        while v <= hi {
            bits |= 1 << v;
            v += step;
        }
    }
    Ok(bits)
}

fn parse_cron(text: &str) -> Result<Cron, String> {
    let fields: Vec<&str> = text.split_whitespace().collect();
    if fields.len() != 5 {
        return Err("a cron schedule has five fields: minute hour day-of-month month day-of-week".into());
    }
    let restricted = |f: &str| f != "*" && !f.starts_with("*/") && f != "?";
    fn field(f: &str) -> &str {
        if f == "?" { "*" } else { f }
    }
    let minutes = cron_field(field(fields[0]), 0, 59, &[], 0, "minute")?;
    let hours = cron_field(field(fields[1]), 0, 23, &[], 0, "hour")? as u32;
    let days_of_month = cron_field(field(fields[2]), 1, 31, &[], 0, "day of month")? as u32;
    let months = cron_field(field(fields[3]), 1, 12, &MONTH_NAMES, 1, "month")? as u16;
    let dow = cron_field(field(fields[4]), 0, 7, &DAY_NAMES, 0, "day of week")?;
    // 7 is Sunday too.
    let days_of_week = ((dow | (dow >> 7)) & 0x7f) as u8;
    Ok(Cron {
        minutes,
        hours,
        days_of_month,
        months,
        days_of_week,
        dom_restricted: restricted(fields[2]),
        dow_restricted: restricted(fields[4]),
        fixed_time: !fields[0].contains('*') && !fields[1].contains('*'),
    })
}

fn bits(set: u64, max: u32) -> impl Iterator<Item = u32> {
    (0..=max).filter(move |v| set & (1 << v) != 0)
}

fn cron_date_matches(c: &Cron, d: Date) -> bool {
    if c.months & (1 << d.month()) == 0 {
        return false;
    }
    let dom = c.days_of_month & (1 << d.day()) != 0;
    let dow = c.days_of_week & (1 << d.weekday().to_sunday_zero_offset()) != 0;
    // Classic cron: when both day fields are restricted, either matches.
    if c.dom_restricted && c.dow_restricted { dom || dow } else { dom && dow }
}

/// Whether some date ever matches (Feb 30 never does).
fn cron_has_a_date(c: &Cron) -> bool {
    let Ok(mut d) = Date::new(2024, 1, 1) else { return false };
    for _ in 0..SCAN_DAYS {
        if cron_date_matches(c, d) {
            return true;
        }
        match d.tomorrow() {
            Ok(n) => d = n,
            Err(_) => return false,
        }
    }
    false
}

/// The zone a schedule reads its hours on: the named one, else this computer's.
pub fn zone(name: &str) -> TimeZone {
    let name = name.trim();
    if name.is_empty() {
        return TimeZone::system();
    }
    TimeZone::get(name).unwrap_or_else(|_| TimeZone::system())
}

/// Check a time zone name (empty: this computer's).
pub fn check_zone(name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || TimeZone::get(name).is_ok() {
        Ok(())
    } else {
        Err(format!("\"{name}\" is not a time zone (use an IANA name such as Europe/Istanbul)"))
    }
}

impl Schedule {
    fn date_matches(&self, d: Date) -> bool {
        match self {
            Schedule::Rrule(r) => r.freq != Freq::Weekly || r.by_day.contains(&(d.weekday().to_sunday_zero_offset() as u8)),
            Schedule::Cron(c) => cron_date_matches(c, d),
        }
    }

    /// Fixed wall-clock times on a matching day, or `None` when the day is
    /// walked minute by minute.
    fn fixed_times(&self) -> Option<Vec<(u8, u8)>> {
        match self {
            Schedule::Rrule(r) if r.freq == Freq::Hourly => None,
            Schedule::Rrule(r) => Some(vec![(r.by_hour, r.by_minute)]),
            Schedule::Cron(c) if c.fixed_time => Some(bits(c.hours as u64, 23).flat_map(|h| bits(c.minutes, 59).map(move |m| (h as u8, m as u8))).collect()),
            Schedule::Cron(_) => None,
        }
    }

    fn minute_matches(&self, z: &ZonedDateTime) -> bool {
        match self {
            Schedule::Rrule(r) => z.minute() as u8 == r.by_minute,
            Schedule::Cron(c) => c.minutes & (1 << z.minute()) != 0 && c.hours & (1 << z.hour()) != 0,
        }
    }

    /// Every time on local day `d`, ascending.
    fn times_on(&self, d: Date, tz: &TimeZone) -> Vec<i64> {
        if !self.date_matches(d) {
            return vec![];
        }
        match self.fixed_times() {
            Some(times) => {
                let mut out: Vec<i64> = times
                    .into_iter()
                    .filter_map(|(h, m)| DateTime::new(d.year(), d.month(), d.day(), h as i8, m as i8, 0, 0).ok()?.to_zoned_datetime(tz.clone()).ok())
                    .map(|z| z.timestamp().as_second())
                    .collect();
                out.sort_unstable();
                out.dedup();
                out
            }
            None => {
                // Absolute minutes from this day's start to the next day's: a
                // fall-back hour is walked twice, a skipped one not at all.
                let Some(start) = start_of(d, tz) else { return vec![] };
                let end = d.tomorrow().ok().and_then(|n| start_of(n, tz)).unwrap_or(start + 86_400);
                let mut out = vec![];
                let mut t = start;
                while t < end {
                    if let Ok(ts) = Timestamp::from_second(t)
                        && self.minute_matches(&ts.to_zoned_datetime(tz.clone()))
                    {
                        out.push(t);
                    }
                    t += 60;
                }
                out
            }
        }
    }
}

fn start_of(d: Date, tz: &TimeZone) -> Option<i64> {
    let z = DateTime::new(d.year(), d.month(), d.day(), 0, 0, 0, 0).ok()?.to_zoned_datetime(tz.clone()).ok()?;
    Some(z.start_of_day().ok()?.timestamp().as_second())
}

fn local_date(t: i64, tz: &TimeZone) -> Option<Date> {
    Some(Timestamp::from_second(t).ok()?.to_zoned_datetime(tz.clone()).date())
}

/// The first time after `after` (and not before `dtstart`) the schedule names.
pub fn next_after(s: &Schedule, dtstart: i64, after: i64, tz: &TimeZone) -> Option<i64> {
    let anchor = after.max(dtstart - 1);
    let mut d = local_date(anchor, tz)?;
    for _ in 0..SCAN_DAYS {
        if let Some(t) = s.times_on(d, tz).into_iter().find(|t| *t > anchor) {
            return Some(t);
        }
        d = d.tomorrow().ok()?;
    }
    None
}

/// The latest time at or before `now` (and not before `dtstart`) the schedule names.
pub fn latest_at_or_before(s: &Schedule, dtstart: i64, now: i64, tz: &TimeZone) -> Option<i64> {
    if now < dtstart {
        return None;
    }
    // Back to dtstart and no further; two spare days cover partial ends and short DST days.
    let days = SCAN_DAYS.min((now - dtstart) / 86_400 + 2);
    let mut d = local_date(now, tz)?;
    for _ in 0..=days {
        if let Some(t) = s.times_on(d, tz).into_iter().rev().find(|t| *t <= now) {
            return (t >= dtstart).then_some(t);
        }
        d = d.yesterday().ok()?;
    }
    None
}

/// What a stored schedule says, in words.
pub fn describe(text: &str) -> Describe {
    let Ok(s) = parse(text) else { return Describe::Invalid };
    match &s {
        Schedule::Rrule(r) => match r.freq {
            Freq::Hourly => Describe::Hourly { minute: r.by_minute },
            Freq::Daily => Describe::Daily { hour: r.by_hour, minute: r.by_minute },
            Freq::Weekly if r.by_day == WEEKDAYS => Describe::Weekdays { hour: r.by_hour, minute: r.by_minute },
            Freq::Weekly if r.by_day.len() == 1 => Describe::Weekly { hour: r.by_hour, minute: r.by_minute, day: r.by_day[0] },
            Freq::Weekly => Describe::Custom(text.trim().to_string()),
        },
        Schedule::Cron(c) => {
            let single = |set: u64, max: u32| {
                let mut it = bits(set, max);
                match (it.next(), it.next()) {
                    (Some(v), None) => Some(v as u8),
                    _ => None,
                }
            };
            let minute = single(c.minutes, 59);
            let hour = single(c.hours as u64, 23);
            let all_months = c.months == 0b1_1111_1111_1110;
            let all_dom = c.days_of_month == 0xFFFF_FFFE;
            let all_dow = c.days_of_week == 0x7f;
            let either = c.dom_restricted && c.dow_restricted;
            let every_day = if either { all_dom || all_dow } else { all_dom && all_dow };
            match (minute, hour) {
                (Some(m), _) if c.hours == 0x00FF_FFFF && all_months && every_day => Describe::Hourly { minute: m },
                (Some(m), Some(h)) if all_months && every_day => Describe::Daily { hour: h, minute: m },
                (Some(m), Some(h)) if all_months && all_dom && !either && c.days_of_week == 0b0011_1110 => Describe::Weekdays { hour: h, minute: m },
                (Some(m), Some(h)) if all_months && all_dom && !either && c.days_of_week.count_ones() == 1 => {
                    Describe::Weekly { hour: h, minute: m, day: c.days_of_week.trailing_zeros() as u8 }
                }
                _ => Describe::Custom(text.trim().to_string()),
            }
        }
    }
}

const EN_DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/// The English label the CLI prints.
pub fn label_en(text: &str) -> String {
    match describe(text) {
        Describe::Hourly { minute } => format!("Hourly at :{minute:02}"),
        Describe::Daily { hour, minute } => format!("Daily at {hour:02}:{minute:02}"),
        Describe::Weekdays { hour, minute } => format!("Weekdays at {hour:02}:{minute:02}"),
        Describe::Weekly { hour, minute, day } => format!("{}s at {hour:02}:{minute:02}", EN_DAYS[day as usize % 7]),
        Describe::Custom(s) => s,
        Describe::Invalid => "Invalid schedule".into(),
    }
}

/// A time on this computer's clock, "2026-12-10 09:00" ("-" for none).
pub fn local_time(t: i64) -> String {
    if t <= 0 || t == i64::MAX {
        return "-".into();
    }
    Timestamp::from_second(t).map(|ts| ts.to_zoned_datetime(TimeZone::system()).strftime("%Y-%m-%d %H:%M").to_string()).unwrap_or_default()
}

/// "HH:MM" → (hour, minute).
pub fn parse_time(s: &str) -> Option<(u8, u8)> {
    let (h, m) = s.trim().split_once(':')?;
    let (h, m) = (h.parse::<u8>().ok()?, m.parse::<u8>().ok()?);
    (h <= 23 && m <= 59).then_some((h, m))
}

/// A day of the week: 0-6 (0 = Sunday) or a name ("mon", "Monday").
pub fn parse_day(s: &str) -> Option<u8> {
    let s = s.trim();
    if let Ok(n) = s.parse::<u8>() {
        return (n <= 7).then_some(n % 7);
    }
    let up = s.to_ascii_uppercase();
    DAY_NAMES.iter().position(|d| up.starts_with(d) || (up.len() == 2 && d.starts_with(&up))).map(|i| i as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(tz: &TimeZone, y: i16, mo: i8, d: i8, h: i8, mi: i8) -> i64 {
        DateTime::new(y, mo, d, h, mi, 0, 0).unwrap().to_zoned_datetime(tz.clone()).unwrap().timestamp().as_second()
    }

    fn utc() -> TimeZone {
        TimeZone::UTC
    }

    #[test]
    fn presets_build_rrules() {
        assert_eq!(build_rrule(Preset::Hourly, 9, 15, 1), "FREQ=HOURLY;BYMINUTE=15");
        assert_eq!(build_rrule(Preset::Daily, 8, 30, 1), "FREQ=DAILY;BYHOUR=8;BYMINUTE=30");
        assert_eq!(build_rrule(Preset::Weekdays, 9, 0, 1), "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0");
        assert_eq!(build_rrule(Preset::Weekly, 14, 0, 4), "FREQ=WEEKLY;BYDAY=TH;BYHOUR=14;BYMINUTE=0");
        for p in Preset::ALL {
            assert!(parse(&build_rrule(p, 9, 0, 1)).is_ok());
        }
    }

    #[test]
    fn rrules_refuse_parts_the_scheduler_would_drop() {
        assert!(parse("FREQ=DAILY;BYHOUR=9;BYMINUTE=0;INTERVAL=1").is_ok());
        assert!(parse("FREQ=DAILY;INTERVAL=2").unwrap_err().contains("INTERVAL=2"));
        assert!(parse("FREQ=DAILY;COUNT=3").is_err());
        assert!(parse("FREQ=MONTHLY").is_err());
        assert!(parse("FREQ=WEEKLY;BYHOUR=9").is_err(), "weekly needs days");
        assert!(parse("FREQ=HOURLY;BYHOUR=9").is_err());
        assert!(parse("FREQ=DAILY;BYHOUR=24").is_err());
        assert!(parse("FREQ=DAILY;FREQ=DAILY").is_err());
    }

    #[test]
    fn cron_fields_parse_and_refuse() {
        assert!(parse("*/10 * * * *").is_ok());
        assert!(parse("0 9 * * 1-5").is_ok());
        assert!(parse("0 9 * JAN-MAR MON,FRI").is_ok());
        assert!(parse("0 9 * * 7").is_ok(), "7 is Sunday");
        assert!(parse("0 9 * *").is_err());
        assert!(parse("60 * * * *").is_err());
        assert!(parse("*/0 * * * *").is_err());
        assert!(parse("*/61 * * * *").is_err());
        assert!(parse("5-1 * * * *").is_err());
        assert!(parse("0 0 30 2 *").unwrap_err().contains("never"));
        assert!(parse("0 0 29 2 *").is_ok(), "leap days come");
    }

    #[test]
    fn next_run_of_presets_in_utc() {
        let tz = utc();
        let now = at(&tz, 2026, 12, 9, 10, 20); // a Wednesday
        let daily = parse("FREQ=DAILY;BYHOUR=9;BYMINUTE=0").unwrap();
        assert_eq!(next_after(&daily, 0, now, &tz), Some(at(&tz, 2026, 12, 10, 9, 0)));
        let hourly = parse("FREQ=HOURLY;BYMINUTE=15").unwrap();
        assert_eq!(next_after(&hourly, 0, now, &tz), Some(at(&tz, 2026, 12, 9, 11, 15)));
        let weekdays = parse(&build_rrule(Preset::Weekdays, 9, 0, 1)).unwrap();
        let friday = at(&tz, 2026, 12, 11, 12, 0);
        assert_eq!(next_after(&weekdays, 0, friday, &tz), Some(at(&tz, 2026, 12, 14, 9, 0)), "Friday afternoon → Monday");
        let weekly = parse(&build_rrule(Preset::Weekly, 14, 0, 4)).unwrap();
        assert_eq!(next_after(&weekly, 0, now, &tz), Some(at(&tz, 2026, 12, 10, 14, 0)));
        // Exactly on a slot: the next one, not this one.
        let nine = at(&tz, 2026, 12, 9, 9, 0);
        assert_eq!(next_after(&daily, 0, nine, &tz), Some(at(&tz, 2026, 12, 10, 9, 0)));
        // Never before dtstart.
        assert_eq!(next_after(&daily, at(&tz, 2027, 1, 1, 0, 0), now, &tz), Some(at(&tz, 2027, 1, 1, 9, 0)));
    }

    #[test]
    fn cron_next_and_latest() {
        let tz = utc();
        let now = at(&tz, 2026, 12, 9, 10, 23);
        let every10 = parse("*/10 * * * *").unwrap();
        assert_eq!(next_after(&every10, 0, now, &tz), Some(at(&tz, 2026, 12, 9, 10, 30)));
        assert_eq!(latest_at_or_before(&every10, 0, now, &tz), Some(at(&tz, 2026, 12, 9, 10, 20)));
        let nightly = parse("0 18 * * 1-5").unwrap();
        assert_eq!(next_after(&nightly, 0, now, &tz), Some(at(&tz, 2026, 12, 9, 18, 0)));
        assert_eq!(latest_at_or_before(&nightly, 0, now, &tz), Some(at(&tz, 2026, 12, 8, 18, 0)));
        // Both day fields restricted: either one matches (classic cron).
        let either = parse("0 0 1 * MON").unwrap();
        assert_eq!(next_after(&either, 0, now, &tz), Some(at(&tz, 2026, 12, 14, 0, 0)));
        let leap = parse("0 0 29 2 *").unwrap();
        assert_eq!(next_after(&leap, 0, now, &tz), Some(at(&tz, 2028, 2, 29, 0, 0)));
    }

    #[test]
    fn latest_stops_at_dtstart() {
        let tz = utc();
        let daily = parse("FREQ=DAILY;BYHOUR=9;BYMINUTE=0").unwrap();
        let created = at(&tz, 2026, 12, 9, 10, 0);
        assert_eq!(latest_at_or_before(&daily, created, at(&tz, 2026, 12, 9, 12, 0), &tz), None);
        assert_eq!(latest_at_or_before(&daily, created, at(&tz, 2026, 12, 11, 12, 0), &tz), Some(at(&tz, 2026, 12, 11, 9, 0)));
        assert_eq!(latest_at_or_before(&daily, created, created - 10, &tz), None);
    }

    #[test]
    fn hours_are_read_on_the_automations_zone() {
        let ist = TimeZone::get("Europe/Istanbul").unwrap(); // UTC+3, no DST
        let ny = TimeZone::get("America/New_York").unwrap();
        let daily = parse("FREQ=DAILY;BYHOUR=9;BYMINUTE=0").unwrap();
        let now = at(&utc(), 2026, 12, 9, 0, 0);
        assert_eq!(next_after(&daily, 0, now, &ist), Some(at(&utc(), 2026, 12, 9, 6, 0)));
        assert_eq!(next_after(&daily, 0, now, &ny), Some(at(&utc(), 2026, 12, 9, 14, 0)));
        // A weekday rule reads the weekday on its own zone: Saturday 01:00 in
        // Istanbul is still Friday in New York.
        let fri_ny = parse("0 20 * * 5").unwrap();
        let sat_utc = at(&utc(), 2026, 12, 12, 0, 30);
        assert_eq!(latest_at_or_before(&fri_ny, 0, sat_utc, &ny), Some(at(&ny, 2026, 12, 4, 20, 0)));
        assert_eq!(latest_at_or_before(&fri_ny, 0, at(&utc(), 2026, 12, 12, 2, 0), &ny), Some(at(&ny, 2026, 12, 11, 20, 0)));
        assert!(check_zone("Europe/Istanbul").is_ok());
        assert!(check_zone("").is_ok());
        assert!(check_zone("Mars/Olympus").is_err());
    }

    #[test]
    fn daylight_saving_follows_rfc5545() {
        let ny = TimeZone::get("America/New_York").unwrap();
        // 2026-03-08: 02:00 → 03:00. A 02:30 run fires at 03:30.
        let skipped = parse("FREQ=DAILY;BYHOUR=2;BYMINUTE=30").unwrap();
        let before = at(&ny, 2026, 3, 8, 0, 0);
        let got = next_after(&skipped, 0, before, &ny).unwrap();
        assert_eq!(got, at(&ny, 2026, 3, 8, 3, 30));
        // 2026-11-01: 02:00 → 01:00. A 01:30 run fires once, on the first pass.
        let repeated = parse("FREQ=DAILY;BYHOUR=1;BYMINUTE=30").unwrap();
        let first = next_after(&repeated, 0, at(&ny, 2026, 11, 1, 0, 0), &ny).unwrap();
        let second = next_after(&repeated, 0, first, &ny).unwrap();
        assert_eq!(second - first, 25 * 3600, "next day, not the repeated hour");
        // Hourly walks absolute minutes: the repeated 01:15 fires twice.
        let hourly = parse("FREQ=HOURLY;BYMINUTE=15").unwrap();
        let a = next_after(&hourly, 0, at(&ny, 2026, 11, 1, 0, 30), &ny).unwrap();
        let b = next_after(&hourly, 0, a, &ny).unwrap();
        assert_eq!(b - a, 3600);
        assert_eq!(Timestamp::from_second(b).unwrap().to_zoned_datetime(ny.clone()).hour(), 1);
    }

    #[test]
    fn describe_names_presets_and_matching_cron() {
        assert_eq!(describe("FREQ=HOURLY;BYMINUTE=5"), Describe::Hourly { minute: 5 });
        assert_eq!(describe("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0"), Describe::Weekdays { hour: 9, minute: 0 });
        assert_eq!(describe("0 9 * * 1-5"), Describe::Weekdays { hour: 9, minute: 0 });
        assert_eq!(describe("30 8 * * *"), Describe::Daily { hour: 8, minute: 30 });
        assert_eq!(describe("15 * * * *"), Describe::Hourly { minute: 15 });
        assert_eq!(describe("0 14 * * 4"), Describe::Weekly { hour: 14, minute: 0, day: 4 });
        assert_eq!(describe("FREQ=WEEKLY;BYDAY=TU,TH,SA;BYHOUR=9"), Describe::Custom("FREQ=WEEKLY;BYDAY=TU,TH,SA;BYHOUR=9".into()));
        assert_eq!(describe("*/10 * * * *"), Describe::Custom("*/10 * * * *".into()));
        assert_eq!(describe("nope"), Describe::Invalid);
        assert_eq!(label_en("0 14 * * 4"), "Thursdays at 14:00");
        assert_eq!(parse_time("09:05"), Some((9, 5)));
        assert_eq!(parse_time("24:00"), None);
        assert_eq!(parse_day("mon"), Some(1));
        assert_eq!(parse_day("Sunday"), Some(0));
        assert_eq!(parse_day("7"), Some(0));
        assert_eq!(parse_day("TH"), Some(4));
    }
}
