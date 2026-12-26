import { describe, expect, it } from 'vitest';
import { demoFiles, emptyDemoSnapshot } from './demo';
import { initialWorkspace, pollDelay, workspaceReducer } from './workspace';

function loaded() {
  const snapshot = emptyDemoSnapshot();
  snapshot.files = demoFiles('/source', '/output', '2026-12-23T10:00:00Z');
  return workspaceReducer(initialWorkspace, { type: 'snapshot', snapshot });
}

describe('polling state preservation', () => {
  it('preserves partial folder drafts and numeric edits through fresh snapshots', () => {
    let state = loaded();
    state = workspaceReducer(state, { type: 'draft', patch: { sourceDir: '/my/NAS', sampleFps: 3 } });
    const snapshot = structuredClone(state.snapshot!); snapshot.settings.sourceDir = '/saved';
    state = workspaceReducer(state, { type: 'snapshot', snapshot });
    expect(state.draft?.sourceDir).toBe('/my/NAS');
    expect(state.draft?.outputDir).toBe('');
    expect(state.draft?.sampleFps).toBe(3);
    expect(state.dirty).toBe(true);
  });
  it('preserves cross-page selection and review, pruning only missing files', () => {
    let state = loaded();
    state = workspaceReducer(state, { type: 'selectPage', ids: state.snapshot!.files.slice(0, 50).map(f => f.id), checked: true });
    state = workspaceReducer(state, { type: 'select', id: 'demo-55', checked: true });
    state = workspaceReducer(state, { type: 'review', id: 'demo-55' });
    const snapshot = structuredClone(state.snapshot!); snapshot.files[0].status = 'exported';
    state = workspaceReducer(state, { type: 'snapshot', snapshot });
    expect(state.selected).toHaveLength(51);
    expect(state.reviewId).toBe('demo-55');
    snapshot.files = snapshot.files.filter(f => f.id !== 'demo-0');
    state = workspaceReducer(state, { type: 'snapshot', snapshot });
    expect(state.selected).toHaveLength(50);
    expect(state.selected).not.toContain('demo-0');
    state = workspaceReducer(state, { type: 'selectPage', ids: snapshot.files.slice(0, 49).map(f => f.id), checked: false });
    expect(state.selected).toEqual(['demo-55']);
  });
  it('accepts canonical saved settings and can discard a later draft', () => {
    let state = loaded();
    state = workspaceReducer(state, { type: 'draft', patch: { sourceDir: '/draft' } });
    const snapshot = structuredClone(state.snapshot!); snapshot.settings.sourceDir = '/canonical'; snapshot.settings.outputDir = '/output';
    state = workspaceReducer(state, { type: 'snapshot', snapshot, saved: true });
    expect(state.dirty).toBe(false); expect(state.draft).toEqual(snapshot.settings);
    state = workspaceReducer(state, { type: 'draft', patch: { confidence: .8 } });
    state = workspaceReducer(state, { type: 'discard' });
    expect(state.draft?.confidence).toBe(.35); expect(state.dirty).toBe(false);
  });
  it('uses one second for active workers/scans and three seconds for idle or disconnected state', () => {
    const snapshot = emptyDemoSnapshot();
    expect(pollDelay(null)).toBe(3000); expect(pollDelay(snapshot)).toBe(3000);
    snapshot.running = true; expect(pollDelay(snapshot)).toBe(1000);
    snapshot.running = false; snapshot.scanning = true; expect(pollDelay(snapshot)).toBe(1000);
  });
});
