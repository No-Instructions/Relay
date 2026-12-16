# Relay 🛰️

[relay.md](https://relay.md/)

True **multiplayer mode** for Obsidian. 💃🕺

-   **Collaborate in real time** with live cursors.
-   **Edit offline** and sync seamlessly when you're back on.
-   **Share folders** and manage access to updates.

[![Relay Product Demo](assets/relay-think-together.gif)](https://relay.md/videos/relay-think-together.mp4)

Relay is a collaborative editing plugin for Obsidian by [System 3](https://system3.md/). It uses CRDTs to enable snappy, local-first, real-time and asynchronous collaboration.

[Join our Discord](https://discord.system3.md) for support and a good time.

### How does Relay work?

In a nutshell, Relay:

1. **Tracks updates to designated folders**. The plugin uses conflict-free replicated data types (CRDTs) to track updates to folders that you designate within your vault.
2. **Relays updates.** It sends those updates up to Relay servers 🛰️, which then echo the updates out to all collaborators on the relay.
3. **Integrates updates.** Your collaborator receives the updates and integrates them seamlessly as they come in.

### The [interoperable.md](https://interoperable.md/) pledge

Your notes stay on disk as standard Markdown files. Relay uses an advanced merge algorithm to sync edits in both directions. Changes from collaborators appear in your local files, and edits made on disk by other editors, scripts, or AI agents sync back to your team.

### What's a CRDT?

Great question. CRDT stands for **conflict-free replicated data type** and it's a technology that's critical to making local-first real-time collaboration work.

> The fundamental idea is this: You have data. This data is stored on multiple replicas. CRDTs describe how to coordinate these replicas to always arrive at a consistent state. [1]

For a great intro and overview, watch the first 10 minutes of this video by Martin Kleppmann. If you want to get into the nitty-gritty, watch the whole thing.

[![Intro to the Modern State of Synchronization](https://f.system3.md/cdn-cgi/image/format=auto,width=600/crdt-explainer-thumnail.png)](https://youtube.com/watch?v=x7drE24geUw)

For more, check out this video: [Intro to the Modern State of Synchronization](https://youtu.be/tSvlvMTHhWY?si=Rp6FepkeS7N6y3zO) by [Kevin Jahns](https://github.com/dmonad). Jahns is the maintainer of [Yjs](https://docs.yjs.dev/), which is the open source CRDT that we use in Relay.

## What can I do with Relay?

Oh, the things you can do.

Here's a video tour:  
[![Watch the video](https://f.system3.md/cdn-cgi/image/format=auto,width=600/walkthrough-video-thumbnail.png)](https://youtu.be/Ol6zDF5vrZo)


### Create a new relay

1. Go to Obsidian settings (gear icon in lower left of Obsidian)
2. Go to Relay settings (on the left, at the bottom)
3. Create new relay
4. Add shared folder(s) to the relay

![Demo - Create a new Relay](https://f.system3.md/cdn-cgi/image/format=auto/create%20a%20new%20relay.gif)

### Add users to the relay by giving them a share key

1. Go to settings for your relay
2. Grab the share key
3. Give it to your people

![Demo -Sharing a Relay](https://f.system3.md/cdn-cgi/image/format=auto/sharing%20a%20relay.gif)

### Collaborate to your heart's content

-   If you're in a note at the same time, you'll see each others' cursors
-   You can edit the same block at the same time (magic of CRDTs)
-   You can edit offline and it'll all be fine when you come back on (CRDTs ftw)
-   If you hit any bugs or have questions/requests let us know in the [Discord](https://discord.system3.md)

### Kick user from a relay

-   Right now anyone with the share key can join the relay
-   So you can kick the user but they could rejoin if they want
-   We'll be adding stricter sharing options in the future

![Demo - Kick a user from a Relay](https://f.system3.md/cdn-cgi/image/format=auto/kick%20user%20from%20a%20relay.webp)

### Join someone else's relay

1. Get their share key
2. Use it to join their relay
3. Add the folders you want to your vault

![Demo - Join a Relay](https://f.system3.md/cdn-cgi/image/format=auto/join%20a%20relay.webp)

### Destroy the relay when you're done

If you're the owner of a relay, you can destroy the copy on the server.

If you're a member but not the owner, you can leave the relay (destroy your connection to the server), and you can destroy the local data.

### Review notes together with Relay Comments

[Relay Comments](https://relay.md/comments) lets your team comment on passages, suggest edits, and accept or reject changes directly in Obsidian. Feedback stays in the Markdown file as plain text and syncs in real time with Relay.

Relay Comments also provides an [interface for AI agents](https://docs.relay.md/comments/use-relay-comments-with-agents/). Agents can reply in threads and suggest edits for review through the Obsidian CLI or by writing CriticMarkup directly in the Markdown file.

### Real-time collaboration with AI agents

With Relay MCP, AI agents can collaborate on shared Obsidian notes in real time, including on the go from a mobile client. Each shared folder supports read-only or edit access.

- **MCP server** — `https://mcp.relay.md/mcp` · [Relay MCP documentation](https://docs.relay.md/mcp/)
- **Claude.ai** — [Relay.md connector](https://claude.ai/plugins/id/plugin_01NpxobnmjWPjyA9Wf24uK6p) · [Setup guide](https://docs.relay.md/mcp/connect-claude/)

## FAQ

Asked more or less frequently.

### Which file types are supported?

Relay currently has two types of storage, document storage and attachment storage.
Document storage is backed by our real-time CRDT servers, while Attachments are stored as file blobs.

Document storage:
-   Folders
-   Markdown files
-   Canvases

Attachment storage:
-   Bases
-   Images
-   Audio
-   Video
-   PDFs
-   Other files (must be enabled in settings)


### How much does Relay cost?

#### Free ($0)
- Up to 3 users
- 1 GB cloud storage included
- BYO storage (unmetered, self-host only)
- Community support

#### Hobby ($5 per month total)
- Up to 6 users
- 10 GB cloud storage included
- BYO storage (unmetered, self-host only)
- Community support

#### Business Starter ($6 per user per month)
- Up to 50 users
- 20 GB + 5 GB/user cloud storage included
- BYO storage (unmetered)
- Role-based access control
- Custom identity provider integration
- Private Discord / Slack channel
- Email support


We offer discounts for educational use.


### Do I need to be online to use Relay?

Relay is local-first -- this means that all of your edits are tracked locally and the server is used to _relay_ the edits to your collaborators. You can work offline and your edits will be merged once you come back online.

### How are edits merged?

We use a **Conflict-Free Replicable Data Types** (CRDTs) provided by the excellent yjs library.

### Is Relay Open Source?

The Obsidian plugin code is MIT licensed (this repo).

The [Relay Server](https://github.com/No-Instructions/relay-server) is a fork of y-sweet and is MIT licensed.

Our login, permissions, and billing server code is proprietary.


### We don't want your data

Relay’s hybrid model lets your team **collaborate in real time without sending your notes or attachments through our servers**.

You host the [open-source Relay Server](https://github.com/No-Instructions/relay-server) on your private network\*. Your team’s devices sync directly with it. We handle sign-in and permissions and can see [limited metadata](https://docs.relay.md/how-relay-works/what-relay-can-see/), such as shared folder display names. We can’t reach your server or read your files.

**Self-hosting is free on every plan.** Relay doesn’t meter your own storage.

[Hosted Relay MCP](https://docs.relay.md/guides/choose-how-to-host-relay/) works only with Relay Cloud. We plan to open source Relay MCP soon so you can run it on your private network and give AI agents access to your notes without giving us access.

\* Keep your Relay Server accessible only within your private network or VPN. If the server is reachable from the public Internet, the [Relay control plane](https://github.com/No-Instructions/relay-server-template#security-architecture) could issue an access token and use it to read your documents.

For instructions on hosting your Relay Server on fly.io, see [Relay Server Template](https://github.com/No-Instructions/relay-server-template).

[Join our Discord](https://discord.system3.md) for help configuring your self-hosted Relay Server.


### Who's behind Relay?

Relay is made by [System 3](https://system3.md/). The legal entity behind System 3 is No Instructions, LLC.

Right now the whole operation is two people:

-   Dan, a software engineer who has worked at places like [Planet](http://planet.com/) and [Benchling](https://www.benchling.com/)
-   Matt, a product manager and psychotherapist (in training) who has worked at places like [Meta AI](https://ai.meta.com/meta-ai/), [Lumosity](https://www.lumosity.com/en/), and [Big Health](https://www.bighealth.com/)


## Do you have a privacy policy?

Yes: [https://system3.md/Privacy+policy](https://system3.md/Privacy+policy).


## How can I make a responsible security disclosure?

Please email security@system3.md


## Installing Relay

You can search for `Relay` in the Obsidian Community plugins list,
or click this [Obsidian Plugin Link](https://obsidian.md/plugins?search=system3-relay).


[Join our Discord](https://discord.system3.md)!

---

[1] Intro to CRDTs by Lars Hupel [https://lars.hupel.info/topics/crdt/01-intro/](https://lars.hupel.info/topics/crdt/01-intro/)
