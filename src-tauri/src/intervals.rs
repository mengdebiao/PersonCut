#[derive(Debug, Clone, PartialEq)]
pub struct PlannedSegment {
    pub start: f64,
    pub end: f64,
    pub max_confidence: f64,
    pub observations: u64,
}

pub fn plan(
    hits: &[(f64, f64)],
    duration: f64,
    pre: f64,
    post: f64,
    gap: f64,
) -> Vec<PlannedSegment> {
    let mut sorted = hits.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut result: Vec<PlannedSegment> = Vec::new();
    for (time, confidence) in sorted {
        push_hit(&mut result, time, confidence, duration, pre, post, gap);
    }
    result
}

pub fn push_hit(
    result: &mut Vec<PlannedSegment>,
    time: f64,
    confidence: f64,
    duration: f64,
    pre: f64,
    post: f64,
    gap: f64,
) {
    push_sample_hit(result, time, confidence, duration, pre, post, gap, 0.5);
}
pub fn push_sample_hit(
    result: &mut Vec<PlannedSegment>,
    time: f64,
    confidence: f64,
    duration: f64,
    pre: f64,
    post: f64,
    gap: f64,
    sample_seconds: f64,
) {
    if !time.is_finite()
        || !confidence.is_finite()
        || !duration.is_finite()
        || duration <= 0.0
        || time < 0.0
        || time > duration
    {
        return;
    }
    let mut start = (time - pre).max(0.0);
    let mut end = (time + post).min(duration);
    if end <= start {
        let sample = if sample_seconds.is_finite() && sample_seconds > 0.0 {
            sample_seconds
        } else {
            0.5
        };
        end = (time + sample).min(duration);
        start = (end - sample).max(0.0);
    }
    if let Some(last) = result.last_mut() {
        if start <= last.end + gap {
            last.end = last.end.max(end);
            last.max_confidence = last.max_confidence.max(confidence);
            last.observations += 1;
            return;
        }
    }
    result.push(PlannedSegment {
        start,
        end,
        max_confidence: confidence,
        observations: 1,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn merges_intervals_within_gap() {
        let result = plan(&[(5.0, 0.5), (9.0, 0.8)], 20.0, 0.0, 3.0, 2.0);
        assert_eq!(
            result,
            vec![PlannedSegment {
                start: 5.0,
                end: 12.0,
                max_confidence: 0.8,
                observations: 2
            }]
        );
    }
    #[test]
    fn clamps_padding_and_keeps_disjoint_intervals() {
        let result = plan(&[(1.0, 0.5), (19.0, 0.7)], 20.0, 5.0, 10.0, 0.0);
        assert_eq!(result[0].start, 0.0);
        assert_eq!(result[0].end, 11.0);
        assert_eq!(result[1].start, 14.0);
        assert_eq!(result[1].end, 20.0);
    }
    #[test]
    fn no_detection_stays_empty() {
        assert!(plan(&[], 20.0, 5.0, 10.0, 3.0).is_empty());
    }
    #[test]
    fn zero_padding_retains_positive_sample_interval_at_boundaries() {
        let first = plan(&[(0.0, 0.8)], 2.0, 0.0, 0.0, 0.0);
        assert_eq!((first[0].start, first[0].end), (0.0, 0.5));
        let last = plan(&[(2.0, 0.8)], 2.0, 0.0, 0.0, 0.0);
        assert_eq!((last[0].start, last[0].end), (1.5, 2.0));
    }
}
