# Engineering workflow

Each module of a product, and the product level, holds its spec in registers, each holding items of given kinds that are written, discussed and signed. A stage is the kind of register on the chain: it builds on the stages before it, opens once they are complete, its items reference their items, and it asks for a coverage of each of their items of the kinds it covers. Every module also holds its own domain model in a register of another kind, beside the chain, and the product level holds the product-wide model.

```text
Module Overview → Capabilities → Features and Target Users → Needs
→ Requirements → Acceptance Criteria → Boundary → Abstract tests
```

Abstract tests build on both Acceptance Criteria and Boundary.

## Stages and kinds

| Stage | Kinds of item | Covers |
| --- | --- | --- |
| Module Overview | purpose | nothing |
| Capabilities | capability | the purpose |
| Features and Target Users | feature, target user | each capability, by its features |
| Needs | user story, quality goal, constraint | each feature, by its user stories |
| Requirements | requirement (functional, quality or constraint) | each user story, quality goal and constraint |
| Acceptance Criteria | acceptance criterion | each requirement |
| Boundary | boundary statement, operation | nothing |
| Abstract tests | abstract test | each acceptance criterion and each operation |

## Published rules

Every writer and every signer of a kind works to the same published rules. A kind's rules start with the question its items answer, then hold its own rules, the rules every kind shares, and examples: one item of the kind, and for each kind in its register and in the stages next to it, an item of that kind that could pass for one of this kind, with a sentence saying why it does not. A rule a form can enforce, such as a required field, is enforced when the item is saved instead.

## Progress

A stage is open while every stage it builds on, directly or through other stages, is complete. A closed stage stays readable but takes no new thread, and no writing or signing outside the work of an open thread; a thread already open in it still takes messages and can be resolved. A register of another kind is never closed. A register is complete when every item, coverage and impact in it is approved and no thread on the register itself is open; a stage also needs at least one item. Changing a complete stage keeps the stages building on it readable but closed until it is complete again.

## Signatures

A signature covers the exact version it was given for: an item's scope, content, references and dependencies, and whether it is removed; a coverage's item and the items referencing it; an impact's item version. It records who gave it. An item, coverage or impact is approved while a signature on it counts, no thread on it is open, and, for an item, it is not out of date.

An item, a coverage or an impact is signable while its register is not a closed stage, no preview is shown, and a signature would record something new: no signature on it counts or, for an item, it rests on an older version of an item it references or depends on. A signature is offered only on what is signable.

Removing an item and moving it to another scope are changes like any other. A removed signed item stays in its place, with its code, until its removal is signed; then it leaves its register, as an item never signed does at once. A removed item, and each version an item rests on, is kept while anything in the project references, depends on, mentions or rests on it. An item changed since its last signature can be returned to the signed version, moving back to the scope it was signed in.

## Dependencies

An item of a stage may depend on an item of a register of another kind, of its own module or the product level; of its own stage; or of a module its own module depends on or the product level, in its stage or one it builds on, directly or through other stages. An entry of a domain model may depend only on entries of its own model and of the product-wide model.

A module depends on another module through a module dependency, an item of its own that names that module; Modules gives the engine these through `ScopeProject.moduleDependencies`. A module dependency that is removed lets no new dependency through. An item that depends on an item of another module also counts as depending on its module's module dependency naming that module, so it goes out of date while that module dependency is changed, removed or not approved.

## Out of date

An item is out of date while an item it references or depends on has changed, is removed, is not approved, or is out of date itself. A change counts if it was made since the item was signed, while the item is exactly as it was signed, or since the item was last edited, while it is not. The same holds for a dependency on an item of another module. An out-of-date item that still holds can be signed as it is.

## Coverage and impact

A coverage is one signature per item of a covered kind: the items referencing it cover it fully. An impact is asked in a stage for each upstream item changed or removed since the stage took it in: no approved item of the stage relies on the change without referencing the item.

## Threads

The spec owner opens a thread with a message on a register, an item, a coverage or an impact, with at most one open thread per unit and any number on a register. Each of their messages sets the thread waiting for an agent, which they assign it to as they send it or later. The agent that has it replies alone or with changes to any items, and only the spec owner resolves a thread.
