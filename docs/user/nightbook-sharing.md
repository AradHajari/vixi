---
sidebar:
  label: Sharing
---

# How sharing works

> From the [nightbook repository](https://github.com/AradHajari/nightbook/blob/main/docs/SHARING.md).

[DESIGN.md](./nightbook-design.md) section 6 says what sharing does. This file says exactly how, for people who check or change
the code in `src/share/`. Everything here is versioned by the number 1 in its labels.

## Keys

Each computer makes, on its own disk (mode 0600; on Windows, a folder for its owner only), an Ed25519 _signing_ key
and a _sealing_ key: age's own kind, ML-KEM-768 with X25519. What lies on a server for years should not open to a
later quantum computer, and age has retired X25519 alone for new files. The keys never leave the computer. Its id is
the hash of its signing key's public half, and stays the same for good. The recovery key is one more sealing key. The
24 words are its 32 bytes; the owner keeps them to show them again, and its public half is in the roster.

## Blobs

A route stores blobs by name. Names say nothing about the content. They always have two parts, and any other name is
ignored, so a name is safe as a path, a branch or a URL. No blob is larger than 64 MB.

| Name                     | Content                                                                          |
| ------------------------ | -------------------------------------------------------------------------------- |
| `<computer>/<hash>`      | A segment. The hash is of the blob itself, so a changed blob is a different blob |
| `<computer>/head`        | The signed list of that computer's current segments                              |
| `roster/<epoch>`         | A signed roster, sealed to its members and the recovery key                      |
| `pair/<transaction>.<n>` | Pairing messages, deleted afterwards                                             |

**Signed** blobs, heads and rosters, are 64 bytes of Ed25519 signature and then the body. The signature covers
`nightbook/1/<vault>/<name>`, a line feed and the body, so no signed blob can stand in for another one.

**Segment**: records as JSON lines, zstd, then age to every member and the recovery key. At most 4 MB before
compression; a reader stops decompressing at 64 MB.

**Head**: `{computer, roster, count, segments, saw, ways}`, signed. `roster` is the hash of the roster it was sealed
for. `count` is the time in milliseconds, or one more than the last count if that is larger: it always goes up, even
after a computer lost its folder, and tells when the computer last wrote. `saw` holds the counts of the other heads it
has merged, which is how the window knows who has confirmed an erasure. `ways` lists the ways this computer uses, as
in a pairing code and without secrets, sealed like a segment, so that a route does not learn of the others.

**Roster**: `{vault, epoch, before, owner, recovery, members: [{id, name, sign, seal, added}]}`, sealed, and the owner's
signature over the sealed bytes. The signature is outside, so that a removed computer can tell a roster that it may not
read from rubbish. `before` is the hash of the previous roster's blob.

## Reading

1. Rosters first. The next epoch must name the current roster in `before` and be signed by the owner. Epochs are
   applied one at a time, and never backwards. Two different rosters with the same epoch stop sharing and say so.
2. For each member's head: the signature must be right, `roster` must be the current one or one we have passed, and
   `count` must be larger than the largest we have merged. A smaller one is ignored. If this route has shown us or
   got from us a larger one before, it is reported as "showing an old copy"; otherwise the route is only behind. The
   same count with other content is reported, and that computer is not read until it writes again.
3. Segments we have not applied are fetched, checked against their hash, opened and applied. Order does not matter.
4. The largest counts and the current roster are kept in our own folder, never read back from a route. A segment gets
   into our folder only after it was merged, so what is there needs no second look.
5. Our own head is read like the others. If a route has a newer one than we remember, our folder was restored from a
   backup: we merge what we had written, and go on from there. Until some route has answered, we write nothing.

A computer that is not in the newest roster is not read. If the owner signed a newer roster that we cannot open, we were
removed: sharing stops and says so.

The store leaves out records that no computer can have meant, such as one dated after the year 9999. Those and lines
that are no record at all are counted, and the rest of the segment is used, so one faulty computer does not stop the
others. What is left out depends on the record alone, never on a clock, so that all computers leave out the same. The
person is told whose they are for as long as that computer's segments hold them. At the next start they are read again
from our own folder, because a newer Nightbook may understand them.

If the store has lost the newest record that we published, it is new or comes from a backup. Then everything in our
own folder is merged into it again, our own records too.

A blob that is not what its name says, or not signed as it must be, is reported, not used, and deleted from the route,
so that a computer that has the right one puts it back. We notice only when we read it: a blob that goes bad after
everybody has merged it is found by the next computer that is added, or by a recovery.

## Writing

A computer publishes the records whose stamp carries its own id. Normally it adds one segment with what is new. More
than 16 segments under 256 KB are combined into one. It rebuilds all its segments when the roster changed (they must
be sealed to the new members), when text was removed from the store for good since it last did (the store counts that
in the same step, so a crash loses nothing), or when the clock was set back. It also writes a new head, with the same
segments, when it merged a head that lists something else than before. That is the answer that confirms an erasure,
and it needs no answer. The last reason for a new head is that the computer uses other ways than it said.

The owner also publishes for those who cannot: for removed computers always, and for every member until that member has
written a head for the current roster. So a new computer finds everything in the owner's segments, even what a computer
wrote that is switched off. If another member has seen more of a removed computer than the owner has, it publishes those
records too.

The order is always: rosters, segments, heads, then deletions. A reader that finds a head whose segments are missing
tries again later.

Blobs that no head lists are deleted. Our own go at once, and so do those that we had and a newer head replaced. Others
may be on their way, ahead of their head, so they go when a second round finds them still unlisted. Blobs of a removed
computer are deleted by everybody who knows that it was removed.

## Several routes

Every route holds the same blobs. A sync lists each route, fetches what is missing here, checks it, then uploads to
each route what that route is missing, including other computers' blobs. So a computer on the tailnet and in a shared
folder carries news between the two.

| Route     | How                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git       | The first part of a name is the branch `nightbook/<vault>/<first part>`, the second a file on it: one commit without a parent, replaced each time with `--force-with-lease`. No history builds up, and nobody overwrites what they have not seen. An empty repository first gets a branch `main` with a few words about what it is, because GitHub never deletes the first branch it got |
| Tailscale | Each computer serves the blobs it has on its tailnet address, port 7433: list and get, nothing else. Every computer of the same person, or with a tag, that answers is a route of its own, only for reading                                                                                                                                                                              |
| Folder    | Files in `Nightbook/<vault>/`, written under a temporary name and renamed                                                                                                                                                                                                                                                                                                                |
| S3        | Objects under `nightbook/<vault>/`                                                                                                                                                                                                                                                                                                                                                       |

### Ways spread by themselves

A way that one computer uses is taken up by the others without a question. After a round, a computer looks at what the
heads of the others list and at what it does not use itself. It takes the one it tried longest ago, finds it as it finds
the routes of a pairing code, and adds it if our vault is already there and the test file of a new route works. Then it
does another round. So a round tries at most one way that fails, and that one rests for ten minutes. The person is not
told, because they did not ask: no Tailscale, no access to the repository, or a folder that has not arrived are all
normal.

- Another computer can only suggest. Its addresses are checked like those that a person types, and nothing is written
  to a place that does not hold our vault yet.
- A way that the person removed is not added again on that computer, until they add it themselves. The others go on.
- A bucket needs a key, which nobody sends. The window says who uses it and asks.
- Two ways are the same if they have the same label: the server and path of a repository, however one signs in, the
  bucket and its server, or the name of a cloud folder.

### Starting twice

The first route of a new vault must not hold another vault. Two computers that both start one, instead of the second
joining the first, is the likely mistake.

## Adding a computer

The owner is A, the new computer is B. `H` is SHA-256. `infoA` and `infoB` are JSON, and hashed as the bytes that were
sent.

1. A makes a one-time SAS key and `infoA = {transaction, vault, roster hash, id, name, sign, seal, one-time key}`. The
   code is: the routes, the vault, the transaction, `H(infoA)` and an expiry ten minutes ahead. It holds no secret: for
   a bucket, B is asked for a key, and for a folder it looks for `Nightbook/<vault>` in its own cloud folders.
2. B checks the expiry, makes its own one-time key and puts `infoB` (the same fields about itself, and `H(infoA)`).
3. A takes the first `infoB`, stops listening for others and puts `infoA`.
4. B checks `infoA` against the hash in the code. Both now derive the shared secret and show three numbers of four
   digits, bound to `H(infoA)` and `H(infoB)`.
5. The person says "the same" on both, within ten more minutes. B puts a MAC over both infos; A checks it, signs the
   next roster with B in it, publishes it and everything B may read, and puts the roster with its own MAC over its hash.
6. B checks the MAC, the roster's signature and its own entry, remembers A as the owner, and does its first round.

The messages go over every route both can use, numbered 1 to 4 in this order: `infoB`, `infoA`, B's MAC, the roster.
Message 0 means "stopped", so that the other side need not wait. A code works once. Anything unexpected ends the
attempt; it never retries by itself. The owner's next round after the time is up deletes what is left.

Why it holds: B knows it talks to A because `infoA` must match the code. A knows it talks to B because the numbers
depend on both infos, and A's one-time key is revealed only after B's info is fixed, so nobody in between can search
for a match. The two approvals stop a code that somebody else sent.

A computer that joins leaves the vault it was in and deletes that vault's blobs from its routes. If somebody still uses
it, their next round puts them back. An owner cannot leave while others depend on it.

## Recovery

The words give the recovery key. On the route, the newest roster that it opens names the computers, and all their
segments are merged. Then a new vault starts, with the same words, and this computer as the owner that publishes for all
of them. The old vault is deleted once the new one is up, unless part of it could not be read.

## Limits we accept

- A route can withhold news. The window shows when each computer last wrote something.
- On Tailscale, both computers must accept connections: each only reads from the other.
- A removed computer keeps what it had, and gets new records from members that have not heard of the removal yet.
- Two programs running as you can do whatever you can.
