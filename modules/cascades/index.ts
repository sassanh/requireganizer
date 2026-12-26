// The Cascades module: the work each thread brings to the spec, its
// cascade: the changes made for the thread, the spec owner's changes to what
// it holds, its open findings, choices and pointers, and the units it
// proposes; what each cascade holds, the interference between them, parking
// and unparking, going through a cascade, and signing what it holds stage by
// stage.
export { type ChangedItem, isParked, parkedAnnotation, parkedChangesOf, parkedReturnOf, resolvedWhileParked } from "./cascade";
export { type CascadesRequest, CascadesClient, type ConfirmedSend, EXITS_GOING_THROUGH } from "./client";
export { type CascadeWork, FRONT_ASKS, FrontAsk, frontRows, FrontState, type FrontWork, type GivenReply, type OpenNote, type ParkedChangeNow, type RegisterToSign, type RegisterWork } from "./desk";
export { unitSigned } from "./holds";
export { type CascadesHostApi, type CascadesHostEvent, CascadesHost, HoldsReachedError, type ItemSetTo, type ThreadsGuard } from "./host";
export { notedUnitId, type Choice, type Finding, type NotedUnit, type PointedPlace, type ProposedUnit } from "./notes";
export { frontLabel, type NamedScopes } from "./namedScopes";
export { type CascadeNote, type ChangeAuthor, type DoneMark, exportedCascades, importedCascades, type MadeChange, type NoteBody, type ParkRequest, parseThreadKey, type Pointer, type RegisterAt, type ReviewAnswer, storedCascadesRecord, type ThreadPlace, threadKey, type UnitThen } from "./record";
export { updateRequest } from "./updateRequest";
export { type CascadesView, type CascadeView, EMPTY_CASCADES_VIEW, type NamedThread, type NoteView, type ReachedThread } from "./view";
