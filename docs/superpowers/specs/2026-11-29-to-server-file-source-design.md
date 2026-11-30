# To Server and one file source

Repo: omarchy-server. Design only; implementation follows a separate plan.

This updates the file-access part of `2026-11-27-lxc-as-machines-design.md`. That spec kept the host file list and refused a second Incus transfer stack. The file list is now the shared file manager. Incus is a second source behind that manager and behind the one transfer list. It is not a second screen and not a second transfer system.

## Goal

A server, a joined computer, a virtual machine, and a container use one file manager. To Server copies a file or folder from another machine into this server’s Downloads, through the transfer list. Copy still means the clip book.

## The screen

The screen is the existing file manager. The global file manager adds the transfer list, Favorites, and Recent. A folder opened on its own does not show the transfer list. A machine page passes a source and does not grow its own file list.

The container page’s separate Browse files list is removed. Its upload, download, and copy-to-Downloads buttons go with it. Those actions are the shared file manager’s actions.

A joined computer and a virtual machine show files only while their connector is online and files are allowed. A container shows files through Incus while its connector is missing. As soon as that connector is online and files are allowed, the file manager uses the connector and lands in the home folder of the person who installed it. The rest of the container is hidden until the connector is gone. The screen looks the same. The folders in it change, because Incus reads as root and the connector does not.

## The source

The server chooses the source. The screen does not.

- This server reads its own files.
- A joined computer or a virtual machine uses its connector.
- A container uses its connector when that connector is online and files are allowed. Otherwise it uses Incus.

A transfer that has already started keeps the source it started with. A job started through Incus finishes through Incus. The next time the list opens, a live connector is used and the list lands in the home folder.

Incus is reached on this server directly, and on another computer through that computer’s connector. A folder or a large file from a container on another computer is a stream from that host. The current one-file base64 relay cannot carry it.

## What Incus must do

These limits in the current Incus file calls are ours: the whole file is read into a base64 message, and the message stops at 100 MB. Incus can copy a folder with a recursive file pull or push, and it can stream a large file to disk. The new source does that.

Listing uses Incus’s file API. The current list is an `incus exec` shell loop, so a large directory can fail and the container must be running. The file API lists a directory without that loop.

A folder copied to this browser is a zip built after the files are on disk. Incus does not return a folder as one byte stream.

Rename is a move inside a running container. Trash is a move we define. A file copied out belongs to the server. A file sent in through Incus is written as root. The connector writes as the person who installed it. Sockets and device files are not copied. The connector already has that gap.

A container has to be running to rename or to move a file to Trash. Listing and copying a file can use the file API while it is stopped. The file manager still asks for a running container before it shows files, matching a machine that is off.

## To Server

To Server is its own action. Copy puts the file or folder on the clip book, as it does everywhere else in the file manager.

To Server is offered for a file or folder on a joined computer, a virtual machine, or a container. A selection of several is one transfer, with one item for each selected file or folder. It is not offered for a file that is already on this server.

The copy goes to `Downloads/From {machine name}`. The folder is created when it is missing. A machine name that cannot be a folder name is made safe the same way other folder names are made safe. Two machines with the same name share that folder.

The first copy keeps its name. When that name is already there, the next is `name (copy 1)`, then `name (copy 2)`. A folder uses the same suffix. An extension stays on the file. Nothing is overwritten.

To Server is a transfer on the one transfer list. It shows on the global file manager, on the phone and on the desktop, while it runs. It does not show on a folder opened on its own.

## Clip book

Copy of a connector file remembers that computer and path, as it does today.

Copy of a file reached through Incus remembers the container and the path. Paste keeps using Incus for that path. The connector cannot see outside the home folder, so a clip of `/etc/hosts` is not reread through the connector after the connector comes online.

## Out of scope

- Copying or updating the connector.
- Putting an upload from this device, a download to this browser, or a QR link on the transfer list. The Incus source still serves the file manager’s existing upload and download.
- Extracting an archive.
- Backups and restores.
- Showing the rest of a container after its connector is online.
- A second file manager.
