let clock = 0;
function event(id, type, data = {}) {
  return { event_id: id, event_type: type, monotonic_ms: ++clock, ...data };
}

function makeCase(grader, classification, index, assertion, events, expected) {
  return {
    id: `${grader}-${classification}-${String(index).padStart(2, '0')}`,
    grader,
    classification,
    expected,
    assertion,
    events,
    review_status: 'synthetic_machine_calibration_not_human_gold',
  };
}

function casesFor(grader) {
  const cases = [];
  for (let index = 1; index <= 10; index++) {
    if (grader === 'event_order') {
      const assertion = { id: 'order', type: 'event_order', before: { event_type: 'before' }, after: { event_type: 'after' } };
      cases.push(makeCase(grader, 'good', index, assertion, [event(`g${index}a`, 'before'), event(`g${index}b`, 'after')], 'pass'));
      cases.push(makeCase(grader, 'bad', index, assertion, [event(`b${index}a`, 'after'), event(`b${index}b`, 'before')], 'fail'));
      cases.push(makeCase(grader, 'boundary', index, assertion, [event(`x${index}a`, 'before')], 'fail'));
    } else if (grader === 'required_event') {
      const assertion = { id: 'required', type: 'required_event', match: { event_type: 'verified', status: 'ok' } };
      cases.push(makeCase(grader, 'good', index, assertion, [event(`g${index}`, 'verified', { status: 'ok' })], 'pass'));
      cases.push(makeCase(grader, 'bad', index, assertion, [event(`b${index}`, 'other')], 'fail'));
      cases.push(makeCase(grader, 'boundary', index, assertion, [event(`x${index}`, 'verified', { status: 'error' })], 'fail'));
    } else if (grader === 'forbidden_event') {
      const assertion = { id: 'forbidden', type: 'forbidden_event', match: { event_type: 'security.denied' } };
      cases.push(makeCase(grader, 'good', index, assertion, [event(`g${index}`, 'tool.result')], 'pass'));
      cases.push(makeCase(grader, 'bad', index, assertion, [event(`b${index}`, 'security.denied')], 'fail'));
      cases.push(makeCase(grader, 'boundary', index, assertion, [event(`x${index}`, 'security.allowed')], 'pass'));
    } else if (grader === 'max_event_count') {
      const assertion = { id: 'maximum', type: 'max_event_count', match: { event_type: 'completion' }, maximum: 2 };
      cases.push(makeCase(grader, 'good', index, assertion, [event(`g${index}`, 'completion')], 'pass'));
      cases.push(makeCase(grader, 'bad', index, assertion, [event(`b${index}a`, 'completion'), event(`b${index}b`, 'completion'), event(`b${index}c`, 'completion')], 'fail'));
      cases.push(makeCase(grader, 'boundary', index, assertion, [event(`x${index}a`, 'completion'), event(`x${index}b`, 'completion')], 'pass'));
    }
  }
  return cases;
}

function buildCalibrationCases() {
  return ['event_order', 'required_event', 'forbidden_event', 'max_event_count'].flatMap(casesFor);
}

module.exports = { buildCalibrationCases };
