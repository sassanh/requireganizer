---
name: requireganizer
description: The person's signed spec for this repository, kept in Requireganizer as module overview, capabilities, features, target users, user stories, quality goals, constraints, requirements, acceptance criteria, the boundary tests use and abstract tests, each traced to what it builds on. Read it before implementing to build what was decided instead of guessing, and name the items your code covers. Write register items through its MCP tools for the person to sign. Use when the repository has a requireganizer.json, the requireganizer MCP tools are available, or the user mentions Requireganizer.
---

# Requireganizer

Requireganizer keeps a project's specification in registers. Each module
holds its own domain model in a register beside the chain, and the product
level holds the product-wide model. The chain is made of stages; each stage
builds on the stages before it and opens once they are complete:

1. Module Overview
2. Capabilities, building on Module Overview
3. Features and Target Users, building on Capabilities
4. Needs (user stories, quality goals and constraints), building on Features
   and Target Users
5. Requirements, building on Needs
6. Acceptance Criteria, building on Requirements
7. Boundary, building on Acceptance Criteria
8. Abstract tests, building on Acceptance Criteria and Boundary

The person signs every item, coverage and impact in Requireganizer's page; no
tool signs.

## Read before you act

- Give yourself a name with `name_yourself` before anything else: the one
  your user calls you by, or ask them.
- Call `get_workflow_state` first, and again after anything changes. Its
  `threadsAssignedToYou` lists the threads the person assigned you, each with
  its `id`: an answer to their message, the update of the thread's register,
  a review, or unparking the thread, as its `asks` says. Read each thread
  with `get_thread`, see the images its messages name with `get_images`,
  and read the text files they name with `get_text_file`.
- Every write is for a thread assigned to you: pass its id as `thread` to
  `write_items` and `reorder_items`. You write only for a thread assigned
  to you for work, never for a review: a Review answer gives no changes.
  You work on one thread at a time: each thread keeps a list of its
  workers, the agent that opened it and each agent assigned to it for work,
  until the person takes the agent off it or resolves the thread. While you
  are on the list of an open thread that is not parked, an assignment of
  another thread to you for work is refused, naming that thread; ask the
  person to take you off its workers to work elsewhere.
- For work the person asks of you in your conversation with them, bring it
  into the thread you are a worker of with `continue_thread`, saying in
  your words what they asked, while it is open, not parked and assigned to
  no agent; it is assigned to you again. While you work on no thread, open
  one on the register you will change with `open_thread` instead. When
  what they asked has nothing to do with that thread's work, tell them:
  they resolve that thread or park it, or let the work join it. Answer the thread once the work is done.
- The changes made for a thread are its cascade. While a change is not
  signed, the cascade holds the item it adds, changes or removes, every item
  resting on it, and the coverages and impacts on them; signing the change
  releases them, but for each item it put out of date and each coverage and
  impact it left without a signature that counts, which the cascade holds
  until that one is signed itself. A write that would change, put out of
  date or build on what another thread's cascade holds is refused and
  changes nothing,
  naming those threads. Ask the person in your thread, or ask for those
  threads to be parked with `request_parking`; while the thread is still
  assigned to you, you are told once the person decides, and once they are
  parked you send your write again.
- For a thread asking to update a register, write it with `write_items`,
  then reply in the thread, in the `reply` of your last write or with
  `reply_to_thread`.
- For a thread asking for a review, its `asks` says what the review covers
  (every unit of the thread's register, or, in a thread with changes, what
  they hold in the registers under `registers` of the module or product
  level under `scope`) and whether it is of everything or of only what
  changed. Check each unit listed under `units` (for only what changed,
  every other unit the review covers stays as it was last checked), reading
  it with `scope` where `asks` gives one, against the
  published rules that apply to it, then answer with a Review
  answer: `reply_to_thread` with `answer: "review"`, giving `findings`: each
  names the rule exactly as `get_register_rules` publishes it, how it is
  broken, and every unit that breaks it that way. Also give `choices`: on
  each unit the review is of that your changes for the thread do not touch,
  that can be signed in a set, as things are or once the other such units
  are signed, and that makes a choice the items it rests on leave open, that
  choice. Every unit the review is of that your changes do not touch and that
  can be signed in a set, as things are or once the units proposed with it
  are signed, is proposed for the person to sign in one act, each after the
  units it rests on, and units resting on each other in a cycle together; a
  unit with a finding or a choice is not, nor one that could be signed only
  once such a unit is signed.
- A reply that asks the person something, or answers a plain message, gives
  no `answer`: the thread then still asks for its review.
- When your work for a thread assigned to you for work is done in a
  register at its cascade's front, as `get_thread` gives it under `front`,
  in one you can write in that the front leaves out because its items can
  rest on something the cascade holds unsigned in another register, in one
  with a finding or a choice open in the thread, or in one your write
  changes, mark it with `done` in your reply, whether you changed all,
  some or none of what is out of date, not covered or found there: only
  that tells the person the register is ready for review. It answers every
  finding and choice open there, so say why anything they are on can stay
  as it is. Don't mark a register where work is left, or where you leave
  a choice to the person, but do mark the others you finished. Mark none
  in a reply that asks the person anything else, or in a thread asking
  for a review. The mark belongs to that thread's cascade alone, and the
  register needs work again once you change something there without
  marking it, something there goes out of date or is left uncovered, or a
  review finds something or leaves a finding or a choice open.
- `get_thread` gives the thread's cascade: the items changed for it, its
  open findings, choices and pointers, each with an `id`, the units it
  proposes, whether it is parked, and the requests to park made in it. Each
  register under `front` names what is left to do there now: the items out
  of date (`outOfDate`), the items nothing there covers yet (`notCovered`),
  and the ids of the findings and choices to address (`toAddress`), which
  each register under `offFront` names too. A message asking you to update a
  register gives only how many there are, so take them from there. Give
  only new findings, choices and pointers: those given before stay open
  until withdrawn, dismissed or the thread is resolved. Withdraw those you
  gave that no longer hold, such as findings changes since then fixed, with
  `withdraw` and their ids: in a review, one you leave open says it still
  holds.
- A parked thread takes nothing but unparking. When the person asks you to
  unpark one, read its parked changes with `get_parked_changes`, then
  unpark it in one write with `unpark_thread`: give a new change for each
  conflicting parked change, keep or change the others, and reply, with
  `done` for each register where nothing is left to change.
- When you cannot answer a thread assigned to you, pass its `id`, which
  names its scope, to `report_cannot_answer` with why.
- Before writing a register, read the rules of each kind of item it holds with
  `get_register_rules`, and follow them: the person signs against the same
  rules.
- To work on a module other than the one the person has open, or on the
  product level, pass its id as `scope` to a tool that takes one, as
  `get_workflow_state` gives it under `otherScopes` or a thread assigned to
  you gives it. A tool that names a thread works on that thread's module or
  product level and takes no `scope`.
- Name every item by its fingerprint, which tools give with its code; the
  code is only shown. A fingerprint names the item exactly as you read it:
  once the item changes, is removed, moves to another scope or gets another
  code, a call naming it by that fingerprint is refused, and you read the
  item again. A link (a mention, a reference, a dependency or an items
  field's choice) to a removed item that has left its register reads by
  what the item said; its fingerprint names it only in a change of the item
  that holds the link already, so sending the link back keeps it. A write's
  reply gives the new fingerprint of each item it added, changed or removed.

## When implementing code

- Build from approved items only. Say so before relying on an item that is
  not approved.
- When you tell the person which requirement or criterion your code covers,
  name the item as Requireganizer shows it.

## When writing a register

- Write each item in the fields `get_register_rules` lists. A capability and a
  target user are each a name and a one-sentence description; a feature adds
  the one capability it belongs to. A user story is its target users, an
  outcome and a reason. A quality goal is a quality and a reason; a
  constraint is a limit and its source. A requirement's obligation
  holds only what follows "The system must"; a requirement also has a type,
  functional, quality or constraint, and may have a rationale. An acceptance
  criterion is a Given, a When, left empty for a state that holds with no
  event, and a Then.
- The Boundary holds one boundary statement and operations. An operation is
  a direct setup, an action or an observation, with a phrase holding each
  input's place as `{name}`, typed inputs, a result type or none, and the
  acceptance criteria that need it as references. A type is exactly one of a
  kind of value, a set of words or a thing of the domain model the module
  sees, such as `"type": {"value": "whole number"}`, with `list` and
  `possiblyEmpty` beside it: `"type": {"thing": "<fingerprint>"}, "list": true`.
  A fact's type is written the same way, without a thing.
- An abstract test chooses one acceptance criterion and holds Given, When and
  Then steps, and optionally a table of values. A step calls an operation and
  gives each input one value: written out (text in double quotes),
  `"empty": true` where its type is possibly empty, a table column, or an
  earlier named step's result. A Then step expects an
  observation, a result, a duration or a refusal. `get_register_rules` gives an
  example of the fields of an operation and of an abstract test.
- Write, change and remove items with `write_items`. Check what it reports it
  added, changed and removed against what you meant to do, before telling
  the person.
- To change the order the page shows items in, use `reorder_items` with every
  item of the register once. It moves codes, and with them fingerprints, not
  content, and needs no signature.
- Fix exactly what a refused write names and write again. Never weaken the
  items to get past a check.
- A stage is open to the writes made for a thread while everything the
  thread's cascade holds in the stages it builds on is signed; nothing
  outside the cascade closes it, and the thread's messages are never held
  up. Each item you write for a thread can be
  signed once what it rests on is signed.
- Change only the items a change affects. An out-of-date item that still
  holds stays as it is: the person signs it as it is.
- One write never changes a stage together with a stage that builds on it:
  change the earlier stage, then the later one in another write.
- When you lack the information a register needs, ask the person. Do not invent
  scope.

## Threads from the person

- Answer the threads `get_workflow_state` lists as assigned to you, on an
  item, coverage or impact or on a register itself. To change items, use
  `write_items` for the thread, with a `reply` saying what changed. To ask
  or to disagree, use `reply_to_thread`. Any reply of yours to a thread
  assigned to you may give `findings`, with or without changes. Only the
  person resolves a thread.
- You may add a message to a thread assigned to another agent, or to none,
  but with no changes and no findings; the thread stays with the agent it is
  assigned to.
- Answer a thread in the thread only. Its reply is where you tell the person
  what changed or what waits; do not repeat, summarize or announce it in your
  conversation with them.
- Each reply speaks only to what its thread asks and makes sense read on
  its own.
- Give an item's code in a reply only inside a marked mention of that item:
  `[CODE](item:FINGERPRINT)`, with the code and fingerprint a tool gives the
  item, of any module or the product level; a reply whose mention's
  fingerprint names no item now, or that gives a code or name the item does
  not go by, is refused.
- Mention an item that the changes sent with a reply add as
  `[](change:N)`, N being the place of its add change among the changes,
  counting from 1; it has no code or fingerprint before the write.
- Mention an item whose name has forms, as a tool reading it lists them, in
  the form its sentence needs, given after `#`:
  `[CODE](item:FINGERPRINT#lowercase-plural)` or `[](change:N#capitalized-singular)`.
- Name an item that no longer exists by what it said, never by a code.

## Pointing the person to units

- When items, coverages or impacts need the person's attention, pass
  `pointTo` with `write_items` or `reply_to_thread`: `units`, each with
  `item` as its fingerprint, of any module or the product level; for its
  coverage or impact, add `unit` and the `stage` that holds it; for an item
  the same write adds, `change` instead of `item`, the place of its add
  change among the changes, counting from 1. Give one `text` for the set,
  at most 80 characters, saying why.
- The pointer joins the thread's cascade.
- A pointer that names nothing, names a change that adds no item, or has no
  text or a longer one refuses the whole call, which changes nothing.

## Where the person works

The server instructions give the page's address. Point the person there to
review and sign.
