# Agent entry

`docs/` is developer documentation, written to be read by you. `README.md` is for users and will
not teach you the code. Start at `docs/development.md`: its *Which document a change touches* table
routes a change to the model it touches, and *When it looks wrong* maps a symptom to the decision
that produced it.

Four actions reach outside this tree and no check can catch them, so they are written down. Ask
first, every time, however small: driving the real desktop session instead of the nested one,
publishing (a tag, the AUR package, extensions.gnome.org), force-pushing a shared branch, deleting
the installed extension or the user's dconf. Everything else - editing files, running the check
chain, your own branch - proceed, then report what you observed.

A claim about this tree is settled by the check that reads it, not by prose. `pnpm run check` is the
full chain; `docs/development.md` § Checks says which leg settles what, and what only a live
observation can.

**A comment ceiling moves only after the comments are read.** When a change adds comment lines and
pushes `tools/comment-budget.txt` over its ceiling, read every added comment against
`docs/development.md` § *Comments are for the line they sit on* before touching the number. The
ceiling is a ratchet, and raising it to fit a sentence that explains the model is how the tree
drifts - which is what happened here: a clip fix raised `total` from 4 to 5 for twenty-one lines, and
the sweep that followed deleted five of them as model commentary. Raise it only for lines that survive
the reading, and say in the commit why each does.
