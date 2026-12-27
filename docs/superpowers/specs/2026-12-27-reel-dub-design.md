# Reel Dub design

A Pi skill prepares a reel script and opens a private local recorder. The user reads and can redo individual lines. Completed takes are immediately durable. The tool times and assembles the visuals after recording; nothing changes the speech tempo or makes the voice fit a pre-existing slot. No uploads, accounts, or background music. Drafts, captured chunks, previews and exports stay on this machine.

The local renderer uses animated title cards or AI-selected still/video assets, with text captions burned in and a matching SRT. It trims visual clips to the timing or holds the last frame to fill a longer line. The human watches the finished video before downloading the same MP4 bytes. Closing the tab does not stop a queued render; reopening restores the last preview and completed lines. A crash during recording can lose data not yet acknowledged by the server; acknowledged chunks are offered for recovery, never automatically replacing an earlier completed take.
