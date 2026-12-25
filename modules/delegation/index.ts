// The Delegation module: the threads the spec owner assigns to the agents
// they choose, what they ask of them, and the work agents do on the spec
// through the agent interface the Agents module serves, which goes into each
// thread's cascade.
export { type AssignTarget, type DelegationHostApi, type DelegationHostEvent, DelegationHost, type DelegationView, EMPTY_DELEGATION_VIEW, type MoveRequest, type RegisterAsks, type ReviewRequest, type ThreadDefaults, type WaitingView } from "./host";
export { type ConfirmationRequest, type Confirmer, DelegationClient, type DelegationRequest, storeActionName } from "./client";
export { type ConcernedThread, type ConfirmationNote, ConfirmationNeededError, type ReplacingAction, type WaitingThreadState } from "./desk";
export { exportedDelegation } from "./record";
