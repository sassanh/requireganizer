# Storage

## Where a project lives

A project lives in a file, in the browser, or in a hosted store. A project in a file keeps everything except its history and restore points in that one file, which the project server writes so that it changes only in the lines that hold what changed. Its record, which holds the history, lives in the state directory, under `requireganizer/projects/`. A project in the browser keeps everything, history included, in the browser's own storage. A project in a hosted store lives in a Durable Object's SQLite database, one object for each signed-in spec owner: its identity, its record and a row for each content-addressed piece, the pieces being the project itself, so a project larger than a single stored value is still kept whole.

Images and text files in thread messages are kept apart from the project: in the state directory, in the browser's storage, or, for a hosted store, in an R2 bucket. A message holds only a file's address, the hash of its bytes. The page reads and writes the files directly, not through the project's host. Each project has files of its own, which are deleted with it.

Each change is written as it is made. A failed write is shown at once with what to do, and stays shown until a later write succeeds.

## Outside changes

When the stored project, its name and its id included, changes or is removed outside Requireganizer, such as by checking out another branch or clearing the browser's storage, Requireganizer says so, while the project is open or when it is next opened, and writes nothing over it until you choose. A changed project can be opened, or the project on screen written over it; a project that cannot be opened says why. A removed project can be written back or left removed.

## Item history

Each item keeps when it was added and each version it had, with the time it was made and each signature as a mark on the version it signed. An item moved to another module, or taken out by parking and brought back, keeps its history. The page reads an item's history only when you open it from the item.

## Export and import

An export is one file holding every module with its items, codes, coverages, impacts, signatures, threads with their images and text files, and each item's own history, and never the project's history or restore points. It can leave out threads, or keep only the open ones, drop the times of thread messages, keep signatures with or without their times, or none, and keep item history with or without its times, or none. Two profiles set every option at once: "Include everything", and "Drop personal information", which holds the spec alone, with no threads, signatures, item history, times or agents. A file without signatures holds each item changed since its last signature as it is now, or, if you choose, as last signed, leaving out items never signed; importing such a file reads every item, coverage and impact as signed. Two exports with the same options differ only in the lines that changed between them.

Import replaces the open project, or adds a new one, with exactly what the file holds. A file no export could have written is refused with what is wrong with it.
