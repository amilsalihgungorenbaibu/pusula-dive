const SESSION_STATES = Object.freeze([
  "idle",
  "connecting",
  "connected",
  "renewing",
  "reconnecting",
  "stopping",
  "error"
]);

const SESSION_TRANSITIONS = Object.freeze({
  idle: Object.freeze(["connecting", "error", "stopping"]),
  connecting: Object.freeze(["connected", "error", "idle", "stopping"]),
  connected: Object.freeze(["renewing", "reconnecting", "error", "idle", "stopping"]),
  renewing: Object.freeze(["connected", "reconnecting", "error", "idle", "stopping"]),
  reconnecting: Object.freeze(["connected", "reconnecting", "error", "idle", "stopping"]),
  stopping: Object.freeze(["idle", "error", "stopping"]),
  error: Object.freeze(["connecting", "idle", "error", "stopping"])
});

function canTransition(from, to) {
  if (!SESSION_STATES.includes(from) || !SESSION_STATES.includes(to)) return false;
  return from === to || SESSION_TRANSITIONS[from].includes(to);
}

function createSessionStateMachine({ initial = "idle", onChange = () => {} } = {}) {
  if (!SESSION_STATES.includes(initial)) throw new TypeError("Geçersiz oturum durumu.");
  let state = initial;
  return Object.freeze({
    get state() { return state; },
    canTransition(to) { return canTransition(state, to); },
    transition(to) {
      if (!SESSION_STATES.includes(to)) throw new TypeError(`Geçersiz oturum durumu: ${to}`);
      const from = state;
      const allowed = canTransition(from, to);
      state = to;
      if (from !== to || !allowed) onChange({ from, to, allowed });
      return allowed;
    },
    reset() { state = initial; }
  });
}

module.exports = { SESSION_STATES, SESSION_TRANSITIONS, canTransition, createSessionStateMachine };
