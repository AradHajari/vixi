---
sidebar:
  label: Sharing
---

# How sharing works

> From the [vixi-memory repository](https://github.com/AradHajari/vixi-memory/blob/main/docs/SHARING.md).

[DESIGN.md](./vixi-memory-design.md) section 6 says what sharing does. This file says exactly how, for people who check or change the
code in `src/share/`. The format, its keys and its names on a way still say `nightbook`, the name of the program until
0.2: with another word, nobody could open what is shared already.

Computers share a memory through one or more **ways**: a git repository, a cloud folder, a bucket, or straight from one
to the other over Tailscale. A way lists, gets, puts and deletes files by name. Nobody has to trust it.

## The rule

> **Each computer keeps a folder of encrypted files that together hold its whole memory. It copies this folder to every
> way and reads the folders of the others. It writes and deletes only in its own.**

**Nothing is lost.** A computer deletes a file on a way only when every record of its database is in a file of its
folder, and all those files are on that way. So a record leaves a folder only when the same folder has it in that
version or a later one. This is about one computer and one folder. It needs no order between computers, and nobody has
to know what another one holds.

**No file ever changes, and no two files get the same name.** So an old list, or a cloud that brings changes late and in
another order, can hide something for a while, but it cannot bring anything back or take anything away. A folder that
does not fit the database of its computer is not used any more ("A computer from a backup"). Only a goodbye can be
written once more under its name, if its computer stopped or lost the connection before it noted that the goodbye is
there. It says the same then, with the owner and the key of that moment.

The price is space: a record is there once for each computer. Five computers with 100,000 messages take about 125 MB on
a way.

[MODEL.md](https://github.com/AradHajari/vixi-memory/blob/main/bench/sharing/MODEL.md) describes a model of these rules, apart from the program. It shows for each rule
what goes wrong without it.

## Files on a way

| Name                           | Content                                                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `<computer>.<join>/<hash>.<n>` | Records as JSON lines, at most 4 MB of text, compressed with zstd                                                                        |
| `<computer>.<join>/roster.<n>` | The list of computers that this one goes by                                                                                              |
| `<computer>.<join>/report.<n>` | What a computer says about itself, once a day and when it changes: `{at, folders, authority, erased, ways, gone}`                        |
| `pair/<code>.<0–4>`            | Messages while a computer is added. Whoever has seen one there for an hour deletes it, so it stays until some computer has run that long |

- `<join>` is a random number, new each time a computer begins to use a way. `<n>` is random too, new for each file.
  That of a goodbye is longer: it begins with the number of the folder that it leaves.
- `<hash>` is an HMAC-SHA-256 of the text, with a key that belongs to the vault key. So the same records have the same
  hash on every computer, and nobody downloads them twice. Only computers of the vault can say which text a hash belongs
  to.
- Any other name is ignored. So a name is safe as a path, a branch or an address.

A file with records and a report are `nightbook/1`, a signature (Ed25519) by the computer in whose folder they lie, and
the encrypted rest. The signature covers the format, the vault, the computer, `<kind>.<n>` and the encrypted bytes, so
none can stand in for another one. It is checked before anything is opened, and for records the hash after that. A list
of computers has two other signatures and a part that anybody can read ("Who belongs"). The messages of a pairing are
not signed. What makes them safe is in "Adding a computer".

## Our folder

It is at `~/.vixi/memory/share/<vault>/`, with the same bytes as on the ways. The database knows which files are in it,
which record is in which file, and the hashes of all files that were read, whoever wrote them. That changes together
with the records.

- A record is **loose** if no file has its newest version. A round writes the loose ones into a new file: first the
  file, then the database.
- What was read from another computer's file goes into one file of ours, without what is outdated here. If nothing is
  outdated, our file has the same text and the same hash as theirs.
- Others take the place of a file when a text in it was erased or cut, when more than half of its records are outdated,
  or when there are more than 16 small ones (under 256 KB of text, or from there to 2 MB). What it still holds becomes
  loose, so it is written again before the file is deleted.
- When Vixi Memory starts, it first reads the files in our folder that the database does not know. So the folder is also a
  backup of the database, and nothing in it is lost if sharing stops right after that. What was in them is loose then,
  and is written again with the newest key: perhaps no way has seen it.
- The keys, the list and what else this computer has to know are in `~/.vixi/memory/share/state.json`. Only this file
  has them. It has a version: a later program opens the file of an earlier one, and an earlier one leaves that of a
  later one as it is and asks for an update.

## A round

1. **Look** at every way, and at the lists of computers there. If one is newer, go by it from now on.
2. **Our folder**: write what is loose, then our report if it says something new. This comes after the look, so nothing
   is encrypted for a computer that is not in the newest list.
3. For each way that answers:
   1. **Read** each file of a member that we do not know, _those in our own folder too_. After an old backup came back,
      only they may have what this computer wrote since.
   2. **Put** what is in our folder and not there.
   3. **Delete** what is there under our name and not in our folder.
4. If something was new, begin again, at most three times.
5. Say the goodbyes that wait ("A computer that leaves").

It can stop anywhere. The next round goes on.

**Deleting** happens only if all of this is true:

- Nothing is loose, and nothing was read in this pass.
- The way was listed once more. What is ours and what may go was decided after that, at one moment.
- All files of our folder are in that list.
- What goes was read before.

**A cloud folder** shows what is on this disk, not what its program has carried away, and a deletion can travel first.
So the files of our folder have to be there for an hour. That hour is measured with a clock that nobody can set. It
counts for the files that were ours when it began: if each new note began it again, an erased text would never go while
somebody works all day. On a Mac, iCloud Drive also says how far a file got, and other cloud drives there may. Then
nothing is deleted before the files that stay are up, however long that takes. An old file that never got up holds up
nothing. Where nobody says it, as on Windows and Linux, the hour has to be enough. A folder that shows nothing any more
is filled again after an hour, because after a restart the cloud's program may still be busy.

**What cannot be read** stays where it is and holds up nothing else. It is tried again when it changes, and else after
an hour. After six hours the window says so. A file, a report or a list of a newer version is neither used nor deleted,
in no folder, and the window asks for an update.

**If a file of ours is missing or spoiled there**, it is put back. A place that loses the same one three times in a day
gets it back only once an hour, and the window says that it loses files.

**How often**: a note that is saved goes out after a few seconds. What was said in a conversation waits for the next
round. While somebody uses the memory, a round looks at each way every 20 to 60 seconds, and at a bucket, where each visit
costs something, every 3 to 5 minutes. When nobody does, it is every 1 to 3 minutes if there is something to send, and
else every 10 to 15 minutes.

## A computer that leaves

It can stop using one way, go to another memory with a code or the words, or start anew.

**First it looks there once more** and reads what is new. It writes nothing. If there is something that it cannot read,
the person is asked: "2 files in iCloud Drive cannot be read yet. What is in them may be missing here." The same if a way
does not answer, or on Tailscale a computer; if a newer version shares there; and if somebody took over and the person
has not said yet whether that was them. They try again, or go on anyway. On Tailscale it counts who can be reached there,
whatever that computer left on another way. One that has not said yet which ways it uses counts too.

**Then it says goodbye there**, with a report that says `gone`, and deletes nothing: its folder may hold what nobody has
read yet. The others read it, and then delete all of it but the goodbye. That stays, because a cloud can bring more files
later. If the computer comes back, it begins a new folder, so nobody ever deletes where somebody writes, and a goodbye
is always the last word in its folder. Its time is later than that of all that the computer wrote, whatever the clock
says. So if something still later comes from it by another way, it goes on elsewhere.

A computer from a backup can find its own goodbye with a key that it does not have. It knows it by the number of the folder
in the name, which it signed, and begins a new folder too. In any other folder that number says nothing.

A place that does not answer hears the goodbye later. It is encrypted only when it goes out, after a look at the lists
there and with the newest key, because somebody may have been removed meanwhile. If the computer goes to another memory,
the goodbye is encrypted when it leaves, because after that it has no key of the old one. If a new owner waits for the
answer of the person then, it says none, because that would need the old key. If there are two lists, the newest key may
be in one of the two only, so the goodbye is encrypted with the first one, which is in both. The window says after a week
that the place has not answered, and at once if the computer went to another memory. After 90 days nobody tries any more.

A computer that comes into the same memory again is a new one there. It says no goodbye, because the list says what
became of the one that it was. It takes everything along. Once all of that is in its new folder on a way, it deletes there
what it knows of the old one: perhaps nobody else in the list ever heard of that one.

**Starting anew** is for a computer on which sharing stopped. After an old folder ("A computer from a backup") only the
owner's computer offers it, because every other one can get a code. It begins a new memory with everything that it has,
also in the place of the old one. Nothing there is touched, and the window says where the old files are. Delete them only
when all other computers have come over, each with a code. A computer that has not heard of it goes on
sharing in the old memory until it gets its code, and makes the old folder again if somebody deletes it.

## A copied computer

Two computers with the same keys would undo each other's work for ever. Each notes the numbers of its own reports. If
one sees a report in its name that it did not write, there are two cases. It can be its own, from before a backup came
back: if it is from before the program started, or was on the way at the first visit since then. Then the computer goes
on, and gives all its files new names. The same if it finds a file of records in its own folder that it does not know.
Any other report is by a copy. Then it stops and says why.

## A computer from a backup

The folder with the keys, the list and our files (`share/`) and the database (`memory.db`) can come back together, or
only one of them.

If the database is old, alone or with the folder, the computer reads what it does not know from the ways, also in its
own folders there, and goes on.

If only the folder is old, it can have a key that somebody has who was removed since. So the database notes in which
memory this computer is, as whom, the hashes of the lists that it knows, and when it last heard something about the
memory. The lists are the one that it goes by, those that stopped it, and one that waits for the answer of the person.
If the note says that this computer was removed or left out, or that the person said no to a new owner, that stays so,
whatever the folder says, and nothing goes out from here. If not, the folder **fits** if both of this are true:

- It is about the same computer in the same memory. Or it says that this computer was the one in the note before, and
  what it last knew of that one is not older than the note.
- It knows all lists in the note, if that is about this memory. The one that the computer went by has to be the last one
  in the folder, or one before that. The others can also be lists that the folder does not go by either. That does not
  depend on any clock.

If the folder does not fit, sharing stops here for good:

1. What only the folder has goes into the database. What was erased since stays erased.
2. The keys, that of a bucket too, and our files on this computer are deleted. If it was the owner's computer, the recovery
   words stay, because perhaps nobody has them on paper, but not if the database knows that there are newer ones. Who
   this computer was stays too, and where it shared.
3. Nothing is read or written on any way, and nobody hears a goodbye, because it would need an old key.

If a file in that folder cannot be read, all of it stays. The window says so, and asks before the computer goes on
without it. The memory on this computer works as always.

There are three ways back, and each one works at once:

- **A code.** The computer takes the place of the one that it was in the owner's list ("Adding a computer").
- **The recovery words**, if they are still the newest. It takes over, and the others ask whether that was you.
- **Starting anew**, if this was the owner's computer. The words may be old, and nobody else can give it a code.

Some more cases:

- The folder is written first, and then the database. So a stop between the two never makes the folder look old.
- If the folder is older and its list is still that of the note, the computer goes on, and reads on the ways what it
  lacks.
- If the folder is gone, sharing is off, and a code brings the computer back into its place in the same way.
- If the folder and the database come back together, nothing here shows that they are old. So the lists on a way are read
  before anything is written there. If an owner made new words since, they are gone. It shares as before. To add or
  remove a computer it brings the memory back with its newest recovery words.

The database holds no key and no words for this, because people copy that one file.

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

**Update all computers before you sort or rename anything.** Version 0.1 does not know the title of a note, its place and
the one before, and how often it was used. It leaves them out of what it reads, and shares the rest again as the same
version. Who heard of a note only that way has it without them, and a change made there replaces what the others had.
Each computer shares which version it has, and `/api/state` says which ones are older.

Until then, of two copies of one version the one that has them counts. If two copies of one version have different ones,
no honest computer wrote both, and nobody keeps either. Four things follow:

- 0.1 takes a kind of record that it does not know for a mistake, and tells the person. So how often a note was used
  comes as a mark on something that does not exist, which 0.1 passes over.
- 0.1 has read the files of the others already. So the first time a newer version starts, it reads all of them again.
- What 0.1 saves has no title and no place, also when it corrects a note that has them. It is shown as not sorted.
- If two computers hear of each other only through one with 0.1, each sees what the other moved as not sorted until that
  one is updated.

**All computers should have 0.4 before an AI merges or splits.** To 0.2 and 0.3, what was merged is only hidden. If such a
version forgets the merged memory and erases it before it shares, the ones it was made of come back everywhere.

A line that is no valid record is left out, and the window says how many. A record that is too long for a file stays on
its computer, and the window says that too.

## Who belongs

The list of computers is `{vault, epoch, before, owner, authority, line, keys, members, former}`. It is encrypted to
each member, and to the 24 words. `epoch` and `line` can be read without a key.

It has **two signatures**: by the owner's computer, and by the _authority_, a key that comes from the 24 words. One is
not enough. Somebody who found the words cannot add a computer in silence. They have to take over, and then every
computer that shares says so: one that is kept asks its person, and one that is left out stops and says what happened.
One on which sharing had stopped before looks at no way, except over two lists, so it may not hear of it.

- `before` has the hashes of all earlier lists. So only the newest one has to exist.
- `epoch` is higher than that of every list before it. So also a computer that cannot open a list sees when it cannot come
  after another one.
- `line` has one step for each time the words changed: the new authority and the new owner, signed by the authority
  before.

Each computer keeps the list that it goes by. It also keeps every other list that it has seen and that can still count,
also over a restart, until it goes by one that comes after all of them. Only from these it works out, each time that
something changed, which row of this table is true:

What a computer does when it sees another list:

| The other list                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| comes after ours, with the same authority                           | We go by it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| comes after ours and all others that we know, and the words changed | The person is asked whether that was them. If a list turns up that does not fit, the question goes away, and the last row counts. Until the answer this computer goes by no other list, also not after a restart. Nothing new goes out from here, by no way, and nothing is encrypted with the old key. Only if there were two lists before, all of them are still shown on all ways but Tailscale, and if a code was open, the other computer hears that it ended. What the others write with the keys from before is still read, but goes into our folder only after a yes. A no stops sharing here |
| comes after ours, with the same authority, and we cannot open it    | We were removed. Sharing stops                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| comes after ours, the words changed, and we cannot open it          | Nobody can ask here, because it is encrypted to others. Sharing stops, and the window says: "Somebody took over with your recovery words and left this computer out. What it had is still here. If that was not you, somebody else has your words", and what to do then                                                                                                                                                                                                                                                                                                                               |
| does not come after ours, and is not before it either               | There are two. Sharing stops, and whoever sees both shows both on all its ways, because it can be the only one between two owners. Taking over with the words makes one that comes after both, also if no way shows one of them now, if this computer has seen it before. It gets the keys of both, if this computer can open them. If it cannot open one of them, it lacks the key of that one. Then whoever has that key encrypts its files again with the new one                                                                                                                                  |

Two people can take over with the same words, and neither knows of the other. Then each of the two has new words, and no
list of the one ever comes after a list of the other. A third computer that goes by neither of them yet can end that. If it
takes over with the words of the one, it gets the keys of the other too, if it can open that list, so it reads what both
wrote. The computers that are only in the other list count as removed ones that you do not have any more: the person is
asked about what they left. A computer that goes by one of the two already, and takes over with the words of that one,
opens nothing of the other. That one began with words that were replaced here, and whoever still has those must not bring
anything in.

If two like that go on apart, the window says so on both: "Bee took over with recovery words that you had before, and goes
on apart from this computer." A code brings them together, with everything that both wrote. Until then each keeps its own
files, and one deletes in a folder of the other only once a day, or both would undo each other's work for ever.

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
   B has to be updated to 0.3 first: 0.2 takes only codes that begin with `nightbook1-`, and since 0.3 they begin with
   `vixi-memory1-`. In the other direction it works, and computers that share already do not need a code.
2. B puts `infoB`, with the hash of `infoA` in it. If B was in this memory before, it also says as whom.
3. A takes the first `infoB`, listens to nobody else, and puts `infoA`.
4. B checks it against the code. Both compute a shared secret, and from it three numbers that they show. If the one that
   B was is in A's list, A shows next to them: "This takes the place of MacBook Air in your list." That is the name in
   A's own list, not what B says.
5. The person says on both that the numbers are the same. On A the yes is also for that place. B proves that it has the
   secret (a MAC over both infos). A checks that, does a round, looks once more whether somebody stopped, makes a list with
   B in it and without the one that it was, and sends it with a proof of its own.
6. B checks the proof, the signatures and its own entry. Then it does its first round.

B knows A because `infoA` has to match the hash in the code. A knows B because the numbers depend on both infos: the code
binds A to `infoA` from the start, and A shows it only when it has `infoB` and takes no other one. So somebody in between
has to choose an `infoB` before knowing A's one-time key, and cannot search for one that gives the same numbers. A code
works once, and anything unexpected ends it.

Nobody can take the place of the owner, and a computer that was copied does not ask for one, because the other copy may
still be there. If B names somebody who is not in the list, nothing is said, and B is simply added. What the one that it
was wrote last is read like that of a computer that was removed and is still there.

Both can stop until A makes the list, and if somebody else takes over meanwhile, A stops by itself. After that it is too
late for A, and A says so. B cannot know whether A was that
far. So once B has said yes, it does not say that nothing was shared: "Stopped here. If the other computer lists this
one already, remove it there." It says the same if something fails there after that, for example because the disk is
full. Once B has written down that it is in, it is in. What its first round cannot do, the next one does.

A computer that already shares another memory takes everything along ("A computer that leaves"). An owner first has to
remove the others there, unless sharing stopped.

## Removing a computer

The window asks whether you still have it. If so, what it wrote last is read. Then the owner makes a list without it and
with a new vault key. Everything of ours that no way shows yet is encrypted again with that key.

The removed computer keeps what it had. What lies in its folder and is new to us is neither taken nor deleted in
silence. The person is asked: "Bee was removed, and still had something for you: 14 notes, 3 conversations. Add them, or
delete them?" What we know already goes by itself.

Its reports stay there. If two owners made different lists, a computer that one of them removed can be in the next one,
and then only its goodbye says that nobody uses that folder any more. A report is encrypted and holds no text: only its
time, the folders and ways of the computer, who the owner was, and how many things were erased, with a sum over them.
They change nothing for whoever is added later. If it is the same computer, it gets a new folder and deletes the old
one.

## The 24 words

They bring a memory back when all computers are lost, and make another computer the owner when the owner's is.

1. **Look.** It reads everything in a memory of its own, shows the computers, the notes and conversations and what could
   not be read, and writes nothing.
2. **Take over.** After a yes it makes new words and a new list, in which only the computers stay that the person ticks.
   Nothing goes out before the person says that the new words are on paper.

If that fails, everything is as before: it takes over in a memory of its own, also if it is in the same one already, and
only then leaves the one that it was in. Between the two there is one step on the disk. The goodbyes to another memory
come after that step ("A computer that leaves"). In the same memory, the first round after it sends everything again
under the new key. The old words open nothing new. Whoever types them hears that they were changed since, and that
somebody else has them if it was not you. Tailscale keeps no files, so nothing can be brought back over it. There a code
from a computer that still has the memory helps.

## Ways

| Way       | How                                                                                                                                                                                                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git       | Each file is a branch of its own, `nightbook/<vault>/<folder>/<file>`, with one commit and no history. A list costs one question, and a new note uploads only itself. An empty repository first gets a `main` with a short readme. On GitHub it is `vixi-memory-vault`, or `nightbook-vault` where version 0.2 made one |
| Folder    | `Vixi Memory/<vault>/…`, or `Nightbook/<vault>/…` where that is there already, written beside and renamed. No symbolic link below the chosen folder is followed                                                                                                                                                         |
| S3        | `nightbook/<vault>/…`, sent with `Content-MD5`. Plain http only inside your own network                                                                                                                                                                                                                                 |
| Tailscale | Each computer serves its own folder on its tailnet address, port 7433: list and get, nothing else                                                                                                                                                                                                                       |

**Ways spread by themselves.** A way that one computer uses is taken up by the others, if this memory is there already.
Another computer can only suggest one: it is checked like one that a person types, is never a path for git, and has no
password in it. Plain http is taken for git on this same computer only, and for a bucket inside your own network only.
The window says who added it. One that the person removed does not come back. A bucket needs a key, which nobody sends, so
the window asks for it.

A place that is reached in two ways, such as a repository over https and over ssh, is one place.

## What a way can see

How many computers there are, how many files and how big, when they change, and so also when something is erased, and
when a computer stops using this way. It never sees a word of the memory, or the name of a computer. The same is true
for a removed computer that is still on your tailnet: it sees how many files the others have and how big they are, and
opens nothing new. End its sign-in there too.

A way can hold news back, and it can show an old state to a computer that has nothing yet. The window and `vixi-memory
status` say which computers have not been heard from for two days.

## Limits we accept

- What was not shared yet is lost with a computer.
- A member is trusted. It can change and erase everything until it is removed.
- Whoever has the 24 words _and_ gets at the files can read them, and nobody notices.
- If the folder and the database come from the same old backup, nothing on that computer shows it. It reads the lists on a
  way before it writes there. Over Tailscale alone there is a list only when another computer is on. Until then, what it
  writes is encrypted with the key that it has, and somebody who was removed since and is still on your tailnet can read
  that.
- Whoever copies only `memory.db` of one computer to another one and then uses a code there is shown to the owner as the
  first one: "This takes the place of …". A no changes nothing.
- Somebody who deletes files on a way by hand in the moment between the last look and a deletion can take the last copy
  there. The computers still have it and put it back.
- Somebody who deletes or damages a goodbye leaves a folder that nobody clears. The same happens if a computer comes
  from a backup that does not know one of its folders, and never goes back to that way.
- A place that no computer uses any more keeps what lies there, also what is erased later. No computer looks there. Delete
  it by hand.
- If sharing stopped on a computer, a note is erased there after that, and its database is damaged later, the note can come
  back on that computer. The repair says that it could not save everything.
- A computer can take itself for a copy, and stop, if its clock was set back, it comes from a backup, and a cloud brings
  its own reports late. It says how to go on.
- In a cloud folder, a file that is spoiled but has its old size is not noticed by its writer. The others say that they
  cannot read it.
- Only on a Mac does a cloud drive say how far a file got, and not each one does. The window shows after ten minutes why
  one is refused, and after a day that one still waits. A cloud drive that says nothing and is full or stopped for more
  than an hour can bring a deletion to the others before the file that takes its place. Every computer that had read the
  old one still has it.
- Somebody takes over and leaves out a computer that was the only link to a third one. The third one hears of it only
  when it is added again. Until then the window says since when it has not heard from the others.
- A new computer that stops at the last moment can be in the list already. It says so, and the owner can remove it.
- Nobody passes on what a computer said about itself. So the window goes by what this one heard last:
  - It says that two computers have no way in common, also not through another one, if their last words say that, or a
    day after a computer was added that this one never heard of. If one of them went on since at a place that only a
    third one sees, that is wrong until something arrives that it wrote a day later or more.
  - "Bee may still have what you erased last" is not said if this computer hears of Bee only through another one.
- Until another computer has read the newest list, only the owner's computer puts it on the ways. If it is damaged there and
  that computer is lost at the same time, the new words open nothing.
- An owner whose folder came from an older backup, and who does not have the newest words on paper, starts anew. Nothing
  is lost, but each of the others needs a code.
- Two owners made different lists, and one of them removed a computer that is still in the other one's. When the words
  end that, it counts as one that was not removed: what it wrote is taken without a question, and the person says
  whether it stays.

At most 60 computers, 100,000 files on a way, 8 MB for a file, 1 MB for a list of computers, 4,095 removals and
takeovers together. A round reads for at most five minutes, or 512 MB, and the next one goes on.
