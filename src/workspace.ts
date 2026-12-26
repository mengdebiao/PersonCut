import type { Settings, Snapshot } from './types';

export interface WorkspaceState {
  snapshot: Snapshot | null;
  draft: Settings | null;
  dirty: boolean;
  selected: string[];
  reviewId: string | null;
}
export const initialWorkspace: WorkspaceState = { snapshot: null, draft: null, dirty: false, selected: [], reviewId: null };
export type WorkspaceAction =
  | { type: 'snapshot'; snapshot: Snapshot; saved?: boolean }
  | { type: 'draft'; patch: Partial<Settings> }
  | { type: 'discard' }
  | { type: 'select'; id: string; checked: boolean }
  | { type: 'selectPage'; ids: string[]; checked: boolean }
  | { type: 'clearSelection' }
  | { type: 'review'; id: string };

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case 'snapshot': {
      const ids = new Set(action.snapshot.files.map(f => f.id));
      return { ...state, snapshot: action.snapshot,
        draft: action.saved || !state.dirty ? { ...action.snapshot.settings } : state.draft,
        dirty: action.saved ? false : state.dirty,
        selected: state.selected.filter(id => ids.has(id)),
        reviewId: state.reviewId && ids.has(state.reviewId) ? state.reviewId : action.snapshot.files[0]?.id ?? null,
      };
    }
    case 'draft': return state.draft ? { ...state, dirty: true, draft: { ...state.draft, ...action.patch } } : state;
    case 'discard': return { ...state, dirty: false, draft: state.snapshot ? { ...state.snapshot.settings } : null };
    case 'select': return { ...state, selected: action.checked ? [...new Set([...state.selected, action.id])] : state.selected.filter(id => id !== action.id) };
    case 'selectPage': return { ...state, selected: action.checked ? [...new Set([...state.selected, ...action.ids])] : state.selected.filter(id => !action.ids.includes(id)) };
    case 'clearSelection': return { ...state, selected: [] };
    case 'review': return { ...state, reviewId: action.id };
  }
}

export const pollDelay = (snapshot: Snapshot | null) => snapshot?.running || snapshot?.scanning ? 1000 : 3000;
