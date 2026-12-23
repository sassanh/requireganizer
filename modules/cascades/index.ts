// The Cascades module: the work each thread brings to the spec, its
// cascade: the changes made for the thread, the spec owner's changes to what
// it holds, its open findings, choices and pointers, and the units it
// proposes; what each cascade holds, the interference between them, parking
// and unparking, going through a cascade, and signing what it holds stage by
// stage.
export { type ChangedItem, isParked, parkedChangesOf, parkedReturnOf, resolvedWhileParked } from "./cascade";
export { type CascadesRequest, CascadesClient, type ConfirmedSend } from "./client";
export { type FrontState, type FrontWork, type GivenReply, type ParkedChangeNow, type RegisterAt } from "./desk";
export { type CascadesHostApi, type CascadesHostEvent, CascadesHost, HoldsReachedError, type ItemSetTo, type ThreadsGuard } from "./host";
export { notedUnitId, type Choice, type Finding, type NotedUnit, type PointedPlace, type ProposedUnit } from "./notes";
export { type CascadeNote, type ChangeAuthor, exportedCascades, importedCascades, type MadeChange, type NoteBody, type ParkRequest, parseThreadKey, type Pointer, storedCascadesRecord, type ThreadPlace, threadKey, withImportedCascades } from "./record";
export { type CascadesView, type CascadeView, EMPTY_CASCADES_VIEW, type FrontView, type NamedThread, type NoteView, type ReachedThread } from "./view";
