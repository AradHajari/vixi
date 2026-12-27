---
sidebar:
  label: Sharing
---

# How sharing works

> From the [nightbook repository](https://github.com/AradHajari/nightbook/blob/main/docs/SHARING.md).

[DESIGN.md](./nightbook-design.md) section 6 says what sharing does. This file says exactly how, for people who check or change the
code in `src/share/`.

Computers share a memory through one or more **ways**: a git repository, a cloud folder, a bucket, or straight from one
to the other over Tailscale. A way lists, gets, puts and deletes files by name. Nobody has to trust it.

## The rule

> **Each computer keeps a folder of encrypted files that together hold its whole memory. It copies this folder to every
> way and reads the folders of the others. It writes and deletes only in its own.**

**Nothing is lost.** A computer deletes a file on a way only when every record of its database is in a file of its
folder, and all those files are on that way. So a record leaves a folder only when the same folder has it in that
version or a later one. This is about one computer and one folder. It needs no order between computers, and nobody has
to know what another one holds.

**No file ever changes, and no name is used twice.** So an old list, or a cloud that brings changes late and in another
order, can hide something for a while, but it cannot bring anything back or take anything away.

The price is space: a record is there once for each computer. Five computers with 100,000 messages take about 125 MB on
a way.

[MODEL.md](https://github.com/AradHajari/nightbook/blob/main/bench/sharing/MODEL.md) describes a model of these rules, apart from the program. It shows for each rule
what goes wrong without it.

## Files on a way

| Name                           | Content                                                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `<computer>.<join>/<hash>.<n>` | Records as JSON lines, at most 4 MB of text, compressed with zstd                                                 |
| `<computer>.<join>/roster.<n>` | The list of computers that this one goes by                                                                       |
| `<computer>.<join>/report.<n>` | What a computer says about itself, once a day and when it changes: `{at, folders, authority, erased, ways, gone}` |
| `pair/<code>.<0–4>`            | Messages while a computer is added. They are deleted afterwards                                                   |

- `<join>` is a random number, new each time a computer begins to use a way. `<n>` is random too, new for each file.
- `<hash>` is an HMAC-SHA-256 of the text, with a key that belongs to the vault key. So the same records have the same
  hash on every computer, and nobody downloads them twice. Only computers of the vault can say which text a hash belongs
  to.
- Any other name is ignored. So a name is safe as a path, a branch or an address.

A file with records and a report are `nightbook/1`, a signature (Ed25519) by the computer in whose folder they lie, and
the encrypted rest. The signature covers the format, the vault, the computer, `<kind>.<n>` and the encrypted bytes, so
none can stand in for another one. It is checked before anything is opened, and the hash after that. A list of computers
has two other signatures and a part that anybody can read ("Who belongs"). The messages of a pairing are not signed.
What makes them safe is in "Adding a computer".

## Our folder

It is at `~/.nightbook/share/<vault>/`, with the same bytes as on the ways. The database knows which files are in it,
which record is in which file, and the hashes of all files that were read, whoever wrote them. That changes together
with the records.

- A record is **loose** if no file has its newest version. A round writes the loose ones into a new file: first the
  file, then the database.
- What was read from another computer's file goes into one file of ours, without what is outdated here. If nothing is
  outdated, our file has the same text and the same hash as theirs.
- Others take the place of a file when a text in it was erased or cut, when more than half of its records are outdated,
  or when there are more than 16 small ones (under 256 KB of text, or from there to 2 MB). What it still holds becomes
  loose, so it is written again before the file is deleted.
- A file in our folder that the database does not know is read first. So the folder is also a backup of the database.

## A round

1. **Our folder**: write what is loose, then our report if it says something new.
2. **Look** at every way, and at the lists of computers there. If one is newer, begin again with it.
3. For each way that answers:
   1. **Read** each file of a member that we do not know, _those in our own folder too_. After an old backup came back,
      only they may have what this computer wrote since.
   2. **Put** what is in our folder and not there.
   3. **Delete** what is there under our name and not in our folder.
4. If something was new, begin again, at most three times.

It can stop anywhere. The next round goes on.

**Deleting** happens only if all of this is true:

- Nothing is loose, and nothing was read in this pass.
- The way was listed once more. What is ours and what may go was decided after that, at one moment.
- All files of our folder are in that list.
- What goes was read before.

**A cloud folder** shows what is on this disk, not what its program has carried away, and a deletion can travel first.
So the files of our folder have to be there for an hour. That hour is measured with a clock that nobody can set. It
counts for the files that were ours when it began: if each new note began it again, an erased text would never go while
somebody works all day. iCloud Drive on a Mac also says how far a file got. There nothing is deleted before all of ours
are up, and nothing at all while it refuses one of them. Dropbox, OneDrive, Syncthing and iCloud Drive on Windows do not
say it, so there the hour has to be enough. A folder that shows nothing any more is filled again after an hour, because
after a restart the cloud's program may still be busy.

**What cannot be read** stays where it is and holds up nothing else. It is tried again when it changes, and else after
an hour. After six hours the window says so. A file, a report or a list of a newer Nightbook is neither used nor deleted,
in no folder, and the window asks for an update.

**If a file of ours is missing or spoiled there**, it is put back. A place that loses the same one three times in a day
gets it back only once an hour, and the window says that it loses files.

**How often**: a note that is saved goes out after a few seconds. What was said in a conversation waits for the next
round. While somebody uses the memory, a round looks at each way every 20 to 60 seconds, and at a bucket, where each visit
costs something, every 3 to 5 minutes. When nobody does, it is every 1 to 3 minutes if there is something to send, and
else every 10 to 15 minutes.

## A computer that leaves a way

It says goodbye there, with a report that says `gone`, and deletes nothing: its folder may hold what nobody has read
yet. The others read it, and then delete all of it but the goodbye. That stays, because a cloud can bring more files
later. If the computer comes back, it begins a new folder, so nobody ever deletes where somebody writes, and a goodbye
is always the last word in its folder. Its time is later than that of all that the computer wrote, whatever the clock
says. So if something still later comes from it by another way, it goes on elsewhere.

A computer that stopped because there are two lists says goodbye too. Its newest key may be in one of the two only, so it
encrypts this with the first one, which is in both.

A place that does not answer hears the goodbye later. After a week the window says so, and after 90 days nobody tries
any more.

## A copied computer

Two computers with the same keys would undo each other's work for ever. Each notes the numbers of its own reports. If
one sees a report in its name that it did not write, there are two cases. It can be its own, from before a backup came
back: if it is from before the program started, or was on the way at the first visit since then. Then the computer goes
on, and gives all its files new names. The same if it finds a file of records in its own folder that it does not know.
Any other report is by a copy. Then it stops and says why.

## Records

A record has a key and a version. Two versions meet in the same way everywhere, whatever comes first:

| Record                               | Which one stays                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A text, a mark or a title            | The later one. If both have the same time, the one of the computer with the greater id, and then the one with the greater random number. A new version is always later than the one before, whatever the clock says |
| An erasure                           | It stays for ever and beats everything that it covers                                                                                                                                                               |
| A link between a note and its source | It has one version                                                                                                                                                                                                  |

The same version of a text can have different things cut out as secrets. Then both are cut out. If two texts of one
version differ in any other way, no honest computer wrote both. Then what is not the same in both is cut out, and all of
it if they are not equally long.

A line that is no valid record is left out, and the window says how many. A record that is too long for a file stays on
its computer, and the window says that too.

## Who belongs

The list of computers is `{vault, epoch, before, owner, authority, line, keys, members, former}`. It is encrypted to
each member, and to the 24 words. `epoch` and `line` can be read without a key.

It has **two signatures**: by the owner's computer, and by the _authority_, a key that comes from the 24 words. One is
not enough. Somebody who found the words cannot add a computer in silence. They have to take over, and then every
computer says so: one that is kept asks its person, and one that is left out stops and says what happened.

- `before` has the hashes of all earlier lists. So only the newest one has to exist.
- `line` has one step for each time the words changed: the new authority and the new owner, signed by the authority
  before.

What a computer does when it sees another list:

| The other list                                                   |                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| comes after ours, with the same authority                        | We go by it                                                                                                                                                                                                                                                                                                     |
| comes after ours, and the words changed                          | The person is asked whether that was them. Until the yes, everything goes on with the list from before. A no stops sharing here                                                                                                                                                                                 |
| comes after ours, with the same authority, and we cannot open it | We were removed. Sharing stops                                                                                                                                                                                                                                                                                  |
| comes after ours, the words changed, and we cannot open it       | Nobody can ask here, because it is encrypted to others. Sharing stops, and the window says: "Somebody took over with the 24 words and left this computer out. What it had is still here. If that was not you, somebody else has your words", and what to do then                                                |
| does not come after ours, and is not before it either            | There are two. Sharing stops, and each computer shows its own list on all its ways. Taking over with the words, on a computer that sees both, makes one that comes after both. If it cannot open one of them, it lacks the key of that one. Then whoever has that key encrypts its files again with the new one |

Before the owner makes a list, it has to know the newest one. If all ways are Tailscale, another computer has to be on
for removing one.

## Keys

- **Each computer** makes a key to sign (Ed25519) and one to open (ML-KEM-768 with X25519) on its own disk. They never
  leave it. Its id is the hash of the first. If it leaves the memory and comes back, it makes new ones.
- **The vault keys** are random, of the second kind, and in the list of computers. What is written here is encrypted to
  the newest one with [age](https://age-encryption.org). What was read from a file with an older one is written with that
  older one again: whoever has it could read all of this before. What lies on a server for years should not open to a
  later quantum computer.
- **The 24 words** are 32 random bytes. Two keys come from them: one opens lists of computers, the other is the
  authority.

## Adding a computer

The owner is A, the new computer is B. `infoA` and `infoB` hold public keys and a one-time key. Names go in the code and
encrypted, because a way must not see them.

1. A shows a code, good for ten minutes: the ways, the vault, a random number and the hash of `infoA`. It is no secret.
2. B puts `infoB`, with the hash of `infoA` in it.
3. A takes the first `infoB`, listens to nobody else, and puts `infoA`.
4. B checks it against the code. Both compute a shared secret, and from it three numbers that they show.
5. The person says on both that the numbers are the same. B proves that it has the secret (a MAC over both infos). A
   checks that, looks once more whether somebody stopped, makes a list with B in it, and sends it with a proof of its own.
6. B checks the proof, the signatures and its own entry. Then it does its first round.

B knows A because `infoA` has to match the hash in the code. A knows B because the numbers depend on both infos: the code
binds A to `infoA` from the start, and A shows it only when it has `infoB` and takes no other one. So somebody in between
has to choose an `infoB` before knowing A's one-time key, and cannot search for one that gives the same numbers. A code
works once, and anything unexpected ends it.

Both can stop until A makes the list. After that it is too late for A, and A says so. B cannot know whether A was that far.
So once B has said yes, it does not say that nothing was shared: "Stopped here. If the other computer lists this one
already, remove it there."

A computer that already shares another memory takes everything along. Before that it reads the old one to its end, and
every way there has to answer. An owner first has to remove the others.

## Removing a computer

The window asks whether you still have it. If so, what it wrote last is read. Then the owner makes a list without it and
with a new vault key. Everything of ours that no way shows yet is encrypted again with that key.

The removed computer keeps what it had. What lies in its folder and is new to us is neither taken nor deleted in
silence. The person is asked: "Bee was removed, and still had something for you: 14 notes, 3 conversations. Add them, or
delete them?" What we know already goes by itself.

## The 24 words

They bring a memory back when all computers are lost, and make another computer the owner when the owner's is.

1. **Look.** It reads everything in a memory of its own, shows the computers, the notes and conversations and what could
   not be read, and writes nothing.
2. **Take over.** After a yes it makes new words and a new list, in which only the computers stay that the person ticks.
   Nothing goes out before the person says that the new words are on paper.

If that fails, everything is as before: it takes over in a memory of its own, and only then leaves the one that it was in.
Between the two there is one step on the disk. The old words open nothing new. Tailscale keeps no files, so nothing can be
brought back over it. There a code from a computer that still has the memory helps.

## Ways

| Way       | How                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git       | Each file is a branch of its own, `nightbook/<vault>/<folder>/<file>`, with one commit and no history. A list costs one question, and a new note uploads only itself. An empty repository first gets a `main` with a short readme |
| Folder    | `Nightbook/<vault>/…`, written beside and renamed. No symbolic link below the chosen folder is followed                                                                                                                           |
| S3        | `nightbook/<vault>/…`, sent with `Content-MD5`. Plain http only inside your own network                                                                                                                                           |
| Tailscale | Each computer serves its own folder on its tailnet address, port 7433: list and get, nothing else                                                                                                                                 |

**Ways spread by themselves.** A way that one computer uses is taken up by the others, if this memory is there already.
Another computer can only suggest one: it is checked like one that a person types, is never a path for git, and has no
password in it. Plain http is taken for git on this same computer only, and for a bucket inside your own network only.
The window says who added it. One that the person removed does not come back. A bucket needs a key, which nobody sends, so
the window asks for it.

A place that is reached in two ways, such as a repository over https and over ssh, is one place.

## What a way can see

How many computers there are, how many files and how big, when they change, and so also when something is erased. It
never sees a word of the memory, or the name of a computer. The same is true for a removed computer that is still on
your tailnet: it sees how many files the others have and how big they are, and opens nothing new. End its sign-in there
too.

A way can hold news back, and it can show an old state to a computer that has nothing yet. The window says so
when a computer was not heard of for two days.

## Limits we accept

- What was not shared yet is lost with a computer.
- A member is trusted. It can change and erase everything until it is removed.
- Whoever has the 24 words _and_ gets at the files can read them, and nobody notices.
- Over Tailscale alone, a computer from an old backup hears that it was removed only when another one is on.
- Somebody who deletes files on a way by hand in the moment between the last look and a deletion can take the last copy
  there. The computers still have it and put it back.
- Somebody who deletes or damages a goodbye leaves a folder that nobody clears. The same happens if a computer comes
  from a backup that does not know one of its folders, and never goes back to that way.
- A computer can take itself for a copy, and stop, if its clock was set back, it comes from a backup, and a cloud brings
  its own reports late. It says how to go on.
- In a cloud folder, a file that is spoiled but has its old size is not noticed by its writer. The others say that they
  cannot read it.
- Only iCloud Drive on a Mac says when it fails to upload. The window shows the reason after ten minutes. Another cloud
  drive that is full or stopped for more than an hour can bring a deletion to the others before the file that takes its
  place. Every computer that had read the old one still has it.
- A new computer that stops at the last moment can be in the list already. It says so, and the owner can remove it.
- "Bee may still have what you erased last" is only said of computers that share a way with this one. Nobody passes on
  what others said.

At most 60 computers, 100,000 files on a way, 8 MB for a file, 1 MB for a list of computers, 4,096 removals. A round
reads for at most five minutes, or 512 MB, and the next one goes on.
