"use strict";

import { v4 as uuid } from "uuid";
import {
	offeredFolderRoles,
	offeredRelayRoles,
	type RelayRole,
	type FolderRole,
	type Relay,
	type RelayInvitation,
	type Role,
	type RemoteSharedFolder as RemoteFolder,
	type RelayUser,
	type RelaySubscription,
	type RemoteSharedFolder,
	type StorageQuota,
	type Provider,
	type Permission,
	type Resource,
} from "./Relay";
import PocketBase, {
	type AuthModel,
	type ListResult,
	type RecordModel,
	type RecordSubscription,
} from "pocketbase";
import { ObservableMap } from "./observable/ObservableMap";
import { RelayInstances, HasLogging } from "./debug";
import { customFetch } from "./customFetch";
import type { LoginManager } from "./LoginManager";
import type { Unsubscriber } from "svelte/store";
import { Observable } from "./observable/Observable";
import { PostOffice } from "./observable/Postie";
import {
	PolicyManager,
	type IPolicyManager,
	ObservablePermission,
} from "./PolicyManager";
import {
	resolveProfileAvatar,
	resolveProfileEmail,
	resolveProfileName,
	type ProfileFileUrl,
} from "./User";
import { FeatureFlagManager } from "./flagManager";

interface Identified {
	id: string;
}

export type RelayCollectionMap =
	| ObservableMap<string, FolderRole>
	| ObservableMap<string, RelayRole>
	| ObservableMap<string, RemoteSharedFolder>
	| ObservableMap<string, Relay>
	| ObservableMap<string, StorageQuota>
	| ObservableMap<string, RelaySubscription>;

function hasId(obj: unknown): obj is Identified {
	return typeof (obj as { id?: unknown }).id === "string";
}

interface Named {
	name: string;
}

function hasName(obj: unknown): obj is Named {
	return typeof (obj as { name?: unknown }).name === "string";
}

interface UserDAO extends RecordModel {
	id: string;
	name: string;
	displayName?: string;
	email: string;
	picture?: string;
	avatar?: string;
}

interface RoleDAO extends RecordModel {
	id: string;
	name: string;
}

interface RelayDAO extends RecordModel {
	id: string;
	guid: string;
	name: string;
	version: number;
	path: string;
	user_limit: number;
	creator: string;
	cta: string;
	plan: string;
	provider?: string;
	storage_quota: string;
}

interface ProviderDAO extends RecordModel {
	id: string;
	url: string;
	name: string;
	self_hosted: boolean;
	public_key: string;
	key_type: string;
	key_id: string;
}

interface RemoteFolderDAO extends RecordModel {
	id: string;
	guid: string;
	name: string;
	creator: string;
	relay: string;
	private: boolean;
}

interface RelayRoleDAO extends RecordModel {
	id: string;
	user: string;
	role: string;
	relay: string;
}

export interface FolderRoleGrant {
	user: string;
	role: Role;
}

interface FolderRoleDAO extends RecordModel {
	id: string;
	user: string;
	role: string;
	shared_folder: string;
}

export interface StorageQuotaDAO extends RecordModel {
	id: string;
	name: string;
	updated: string;
	created: string;
	quota: number;
	usage: number;
	pending?: number;
	metered: boolean;
	max_file_size: number;
}

interface RelayInvitationDAO extends RecordModel {
	id: string;
	role: string;
	relay: string;
	key: string;
	enabled: boolean;
}

interface Collection<D, A> {
	collectionName: string;
	items(): A[];
	clear(): void;
	get(id: string): A | undefined;
	ingest(update: D): A;
	delete(id: string): void;
}

/**
 * Marker interface for records that maintain a PocketBase realtime
 * per-record subscription in addition to the top-level collection stream.
 * RelayManager.resubscribeRecords() scans every Store collection for tagged
 * items on reconnect and re-installs their subscriptions.
 */
interface HasRecordSubscription {
	id: string;
	collectionName: string;
	offRecordSubscription?: Unsubscriber;
}

function hasRecordSubscription(x: unknown): x is HasRecordSubscription {
	return (
		typeof x === "object" &&
		x !== null &&
		typeof (x as HasRecordSubscription).id === "string" &&
		typeof (x as HasRecordSubscription).collectionName === "string" &&
		"offRecordSubscription" in x
	);
}

/**
 * The roles a relay or folder grant can name. They are fixed records on the
 * server, so the client holds them as values from the start rather than
 * waiting for a record that happens to expand one: a role it has not seen
 * yet could not be offered, assigned, or named on a grant that refers to it.
 */
const KNOWN_ROLES: readonly { id: string; name: Role }[] = [
	{ id: "2arnubkcv7jpce8", name: "Owner" },
	{ id: "x6lllh2qsf9lxk6", name: "Member" },
	{ id: "egg56uavqlvdwgy", name: "Reader" },
];

function seedKnownRoles(roles: ObservableMap<string, RoleDAO>): void {
	for (const role of KNOWN_ROLES) {
		roles.set(role.id, { ...role } as RoleDAO);
	}
}

class RoleCollection implements Collection<RoleDAO, RoleDAO> {
	collectionName: string = "roles";
	roles: ObservableMap<string, RoleDAO>;

	constructor(roles: ObservableMap<string, RoleDAO>) {
		this.roles = roles;
	}

	items(): RoleDAO[] {
		return this.roles.values();
	}

	clear() {
		// Clearing the store forgets everything learned from the server; the
		// known roles are not learned, so they remain.
		this.roles.clear();
		seedKnownRoles(this.roles);
	}

	get(id: string) {
		return this.roles.get(id);
	}

	ingest(update: RoleDAO): RoleDAO {
		this.roles.set(update.id, update);
		return update;
	}

	delete(id: string) {
		this.roles.delete(id);
	}
}

interface hasRoot {
	aggregate_root: [string, string] | undefined;
}

function hasRoot(obj: unknown): obj is hasRoot {
	return typeof (obj as { aggregate_root?: unknown }).aggregate_root === "object";
}

interface hasPermissionParents {
	permissionParents: [string, string][];
}

function hasPermissionParents(obj: unknown): obj is hasPermissionParents {
	return (obj &&
		Array.isArray(
			(obj as { permissionParents?: unknown }).permissionParents,
		)) as boolean;
}

class Auto implements hasRoot, hasPermissionParents {
	public get aggregate_root(): [string, string] | undefined {
		return;
	}

	public get permissionParents(): [string, string][] {
		return [];
	}
}

class StorageQuotaAuto
	extends Observable<StorageQuota>
	implements StorageQuota, HasRecordSubscription
{
	public readonly collectionName = "storage_quotas";
	public offRecordSubscription?: Unsubscriber;

	constructor(
		private storageQuota: StorageQuotaDAO,
		private relays: ObservableMap<string, Relay>,
	) {
		super();
	}

	update(update: StorageQuotaDAO): StorageQuota {
		this.storageQuota = update;
		return this;
	}

	public get name() {
		return this.storageQuota.name;
	}

	public get id() {
		return this.storageQuota.id;
	}

	public get quota() {
		return this.storageQuota.quota;
	}

	public get pending() {
		return this.storageQuota.pending;
	}

	public get usage(): number {
		return this.storageQuota.usage;
	}

	public get maxFileSize(): number {
		return this.storageQuota.max_file_size;
	}

	public get metered(): boolean {
		return this.storageQuota.metered;
	}

	public get updated(): string {
		return this.storageQuota.updated;
	}

	public get created(): string {
		return this.storageQuota.created;
	}

	public get aggregate_root() {
		return [
			"relays",
			this.relays.find((relay) => relay.storageQuotaId === this.storageQuota.id)
				?.id,
		];
	}
}

class StorageQuotaCollection
	implements Collection<StorageQuotaDAO, StorageQuota>
{
	collectionName: string = "storage_quotas";

	constructor(
		private subscribeRecord: (
			collectionName: string,
			recordId: string,
			expand: string[],
		) => Promise<Unsubscriber | undefined>,
		public storageQuota: ObservableMap<string, StorageQuota>,
		private relays: ObservableMap<string, Relay>,
	) {}

	items(): StorageQuota[] {
		return this.storageQuota.values();
	}

	clear() {
		this.storageQuota.clear();
	}

	get(id: string) {
		return this.storageQuota.get(id);
	}

	ingest(update: StorageQuotaDAO): StorageQuota {
		const existingStorageQuota = this.storageQuota.get(update.id);
		if (existingStorageQuota) {
			existingStorageQuota.update(update);
			this.storageQuota.notifyListeners();
			return existingStorageQuota;
		}
		const storageQuota = new StorageQuotaAuto(update, this.relays);
		void this.subscribeRecord(this.collectionName, update.id, []).then((unsub) => {
			storageQuota.offRecordSubscription = unsub;
		});
		this.storageQuota.set(update.id, storageQuota);
		return storageQuota;
	}

	delete(id: string) {
		const quota = this.storageQuota.get<StorageQuotaAuto>(id);
		quota?.offRecordSubscription?.();
		this.storageQuota.delete(id);
	}
}

class RelayUserAuto extends Auto implements RelayUser {
	private avatarUrl: string;

	constructor(
		private user: UserDAO,
		private getFileUrl: ProfileFileUrl,
		private getStreamerMode: () => boolean,
	) {
		super();
		this.avatarUrl = resolveProfileAvatar(user, getFileUrl);
	}

	public get id() {
		return this.user.id;
	}

	public get name() {
		return resolveProfileName(this.user, "", this.getStreamerMode());
	}

	public get email() {
		return resolveProfileEmail(this.user, "", this.getStreamerMode());
	}

	public get picture() {
		return (
			this.avatarUrl || (this.getStreamerMode() ? "" : this.user.picture || "")
		);
	}

	public update(update: UserDAO): RelayUser {
		this.user = update;
		this.avatarUrl = resolveProfileAvatar(update, this.getFileUrl);
		return this;
	}
}

class ProviderAuto extends Observable<Provider> implements Provider {
	constructor(private provider: ProviderDAO) {
		super();
	}

	public get id() {
		return this.provider.id;
	}

	public get name() {
		return this.provider.name;
	}

	public get url() {
		return this.provider.url;
	}

	public get selfHosted() {
		return this.provider.self_hosted;
	}

	public get publicKey() {
		return this.provider.public_key;
	}

	public get keyType() {
		return this.provider.key_type;
	}

	public get keyId() {
		return this.provider.key_id;
	}

	public update(update: ProviderDAO): Provider {
		this.provider = update;
		return this;
	}
}

class ProviderCollection implements Collection<ProviderDAO, Provider> {
	collectionName: string = "providers";

	constructor(public providers: ObservableMap<string, Provider>) {}

	items(): Provider[] {
		return this.providers.values();
	}

	clear() {
		this.providers.clear();
	}

	get(id: string) {
		return this.providers.get(id);
	}

	ingest(update: ProviderDAO): Provider {
		const existingProvider = this.providers.get(update.id);
		if (existingProvider) {
			existingProvider.update(update);
			this.providers.notifyListeners();
			return existingProvider;
		}
		const provider = new ProviderAuto(update);
		this.providers.set(update.id, provider);
		return provider;
	}

	delete(id: string) {
		this.providers.delete(id);
	}
}

class RemoteFolderAuto
	extends Observable<RemoteFolder>
	implements RemoteFolder, hasPermissionParents
{
	constructor(
		private remoteFolder: RemoteFolderDAO,
		private relays: ObservableMap<string, Relay>,
		private relayRoles: ObservableMap<string, RelayRole>,
		private folderRoles: ObservableMap<string, FolderRole>,
		private users: ObservableMap<string, RelayUser>,
		private user: RelayUser,
	) {
		super();
	}

	update(update: RemoteFolderDAO): RemoteFolder {
		this.remoteFolder = update;
		return this;
	}

	public get id() {
		return this.remoteFolder.id;
	}

	public get guid() {
		return this.remoteFolder.guid;
	}

	public get name() {
		return this.remoteFolder.name;
	}

	public set name(value: string) {
		this.remoteFolder.name = value;
	}

	public get private() {
		return this.remoteFolder.private;
	}

	public get creator() {
		const user = this.users.get(this.remoteFolder.creator);
		if (!user) {
			throw new Error("invalid remote folder");
		}
		return user;
	}

	public get creatorId() {
		return this.remoteFolder.creator;
	}

	public get relay(): Relay {
		const relay = this.relays.get(this.remoteFolder.relay);
		if (!relay) {
			throw new Error("invalid remote folder");
		}
		return relay;
	}

	public get relayId(): string {
		return this.remoteFolder.relay;
	}

	public get role(): Role {
		const isCreator = this.remoteFolder.creator === this.user.id;
		const relayRole = this.relayRoles.find(
			(role) => role.relayId === this.relay.id && role.userId === this.user.id,
		)?.role;
		const role = this.folderRoles.find(
			(role) =>
				role.sharedFolderId === this.remoteFolder.id &&
				role.userId === this.user.id,
		)?.role;
		if (relayRole === "Reader") return "Reader";
		if (!this.remoteFolder.private) {
			if (!relayRole) {
				this.warn("couldn't find role", this.relay.id, this.user, isCreator);
			}
			return isCreator ? "Owner" : relayRole || "Member";
		} else if (role) {
			return role;
		}
		this.warn("couldn't find role", this.relay.id, this.user, isCreator);
		return isCreator ? "Owner" : "Member";
	}

	public get owner() {
		return this.role === "Owner";
	}

	public get aggregate_root(): [string, string] {
		return ["relays", this.remoteFolder.relay];
	}

	public get permissionParents(): [string, string][] {
		const parents: [string, string][] = [];

		if (this.remoteFolder.private) {
			// For private folders, only folder role grants access
			const folderRoleId = this.folderRoles.find((role) => {
				return role.sharedFolderId === this.id && role.userId === this.user.id;
			})?.id;
			if (folderRoleId) {
				parents.push(["shared_folder_roles", folderRoleId]);
			}
		} else {
			// For public folders, relay role grants access
			const relayRoleId = this.relayRoles.find((role) => {
				return role.relayId === this.relayId && role.userId === this.user.id;
			})?.id;
			if (relayRoleId) {
				parents.push(["relay_roles", relayRoleId]);
			}
		}

		return parents;
	}
}

class RemoteFolderCollection
	implements Collection<RemoteFolderDAO, RemoteFolder>
{
	collectionName: string = "shared_folders";

	constructor(
		public remoteFolders: ObservableMap<string, RemoteFolder>,
		private relays: ObservableMap<string, Relay>,
		private folderRoles: ObservableMap<string, FolderRole>,
		private relayRoles: ObservableMap<string, RelayRole>,
		private users: ObservableMap<string, RelayUser>,
		private user: RelayUser,
	) {}

	items(): RemoteFolder[] {
		return this.remoteFolders.values();
	}

	clear() {
		this.remoteFolders.clear();
	}

	get(id: string) {
		return this.remoteFolders.get(id);
	}

	ingest(update: RemoteFolderDAO): RemoteFolder {
		const existingFolder = this.remoteFolders.get(update.id);
		if (existingFolder) {
			existingFolder.update(update);
			this.remoteFolders.notifyListeners();
			return existingFolder;
		}
		const folder = new RemoteFolderAuto(
			update,
			this.relays,
			this.relayRoles,
			this.folderRoles,
			this.users,
			this.user,
		);
		this.remoteFolders.set(update.id, folder);
		return folder;
	}

	delete(id: string) {
		this.remoteFolders.delete(id);
	}
}

class RelayCollection implements Collection<RelayDAO, Relay> {
	collectionName: string = "relays";
	constructor(
		private relays: ObservableMap<string, Relay>,
		private relayRoles: ObservableMap<string, RelayRole>,
		private relayInvitations: ObservableMap<string, RelayInvitation>,
		private remoteFolders: ObservableMap<string, RemoteFolder>,
		private subscriptions: ObservableMap<string, RelaySubscription>,
		private storageQuotas: ObservableMap<string, StorageQuota>,
		private providers: ObservableMap<string, Provider>,
		private user: RelayUser,
	) {}

	items(): Relay[] {
		return this.relays.values();
	}

	clear() {
		this.relays.clear();
	}

	get(id: string) {
		return this.relays.get(id);
	}

	ingest(update: RelayDAO): Relay {
		const existingRelay = this.relays.get(update.id);
		if (existingRelay) {
			existingRelay.update(update);
			this.relays.notifyListeners();
			return existingRelay;
		}
		const relay = new RelayAuto(
			update,
			this.relayRoles,
			this.relayInvitations,
			this.remoteFolders,
			this.subscriptions,
			this.storageQuotas,
			this.providers,
			this.user,
		);
		this.relays.set(relay.id, relay);
		return relay;
	}

	delete(id: string) {
		this.relays.delete(id);
	}
}

class RelayRolesCollection implements Collection<RelayRoleDAO, RelayRole> {
	collectionName: string = "relay_roles";
	relayRoles: ObservableMap<string, RelayRole>;
	relays: ObservableMap<string, Relay>;
	remoteFolders: ObservableMap<string, RemoteFolder>;
	users: ObservableMap<string, RelayUser>;
	roles: ObservableMap<string, RoleDAO>;

	constructor(
		relayRoles: ObservableMap<string, RelayRole>,
		relays: ObservableMap<string, Relay>,
		remoteFolders: ObservableMap<string, RemoteFolder>,
		users: ObservableMap<string, RelayUser>,
		roles: ObservableMap<string, RoleDAO>,
	) {
		this.relayRoles = relayRoles;
		this.relays = relays;
		this.remoteFolders = remoteFolders;
		this.users = users;
		this.roles = roles;
	}

	items(): RelayRole[] {
		return this.relayRoles.values();
	}

	clear() {
		this.relayRoles.clear();
	}

	get(id: string) {
		return this.relayRoles.get(id);
	}

	ingest(update: RelayRoleDAO): RelayRole {
		const existingRole = this.relayRoles.get<RelayRoleAuto>(update.id);
		if (existingRole) {
			existingRole.update(update);
			this.relayRoles.notifyListeners();
			this.remoteFolders.notifyListeners();
			return existingRole;
		}
		const role = new RelayRoleAuto(update, this.relays, this.users, this.roles);
		this.relayRoles.set(role.id, role);
		this.remoteFolders.notifyListeners();
		return role;
	}

	delete(id: string) {
		const relayRole = this.relayRoles.get<RelayRoleAuto>(id);
		if (!relayRole) {
			return;
		}
		this.relayRoles.delete(id);
		this.remoteFolders.notifyListeners();
	}
}

class FolderRolesCollection implements Collection<FolderRoleDAO, FolderRole> {
	collectionName: string = "shared_folder_roles";

	constructor(
		private folderRoles: ObservableMap<string, FolderRole>,
		private remoteFolders: ObservableMap<string, RemoteFolder>,
		private users: ObservableMap<string, RelayUser>,
		private roles: ObservableMap<string, RoleDAO>,
	) {}

	items(): FolderRole[] {
		return this.folderRoles.values();
	}

	clear() {
		this.folderRoles.clear();
	}

	get(id: string) {
		return this.folderRoles.get(id);
	}

	ingest(update: FolderRoleDAO): FolderRole {
		const existingRole = this.folderRoles.get<FolderRoleAuto>(update.id);
		if (existingRole) {
			existingRole.update(update);
			this.folderRoles.notifyListeners();
			this.remoteFolders.notifyListeners();
			return existingRole;
		}
		const role = new FolderRoleAuto(
			update,
			this.remoteFolders,
			this.users,
			this.roles,
		);
		this.folderRoles.set(role.id, role);
		this.remoteFolders.notifyListeners();
		return role;
	}

	delete(id: string) {
		this.folderRoles.delete(id);
		this.remoteFolders.notifyListeners();
	}
}

class RelayInvitationsCollection
	implements Collection<RelayInvitationDAO, RelayInvitation>
{
	collectionName: string = "relay_invitations";
	relayInvitations: ObservableMap<string, RelayInvitation>;
	relays: ObservableMap<string, Relay>;
	roles: ObservableMap<string, RoleDAO>;

	constructor(
		relayInvitations: ObservableMap<string, RelayInvitation>,
		relays: ObservableMap<string, Relay>,
		roles: ObservableMap<string, RoleDAO>,
	) {
		this.relayInvitations = relayInvitations;
		this.relays = relays;
		this.roles = roles;
	}

	items(): RelayInvitation[] {
		return this.relayInvitations.values();
	}

	clear() {
		this.relayInvitations.clear();
	}

	get(id: string) {
		return this.relayInvitations.get(id);
	}

	ingest(update: RelayInvitationDAO): RelayInvitation {
		const existingInvitation = this.relayInvitations.get(update.id);
		if (existingInvitation) {
			existingInvitation.update(update);
			this.relayInvitations.notifyListeners();
			return existingInvitation;
		}
		const invitation = new RelayInvitationAuto(update, this.relays, this.roles);
		this.relayInvitations.set(invitation.id, invitation);
		return invitation;
	}

	delete(id: string) {
		this.relayInvitations.delete(id);
	}
}

class UserCollection implements Collection<UserDAO, RelayUser> {
	collectionName: string = "users";

	constructor(
		private users: ObservableMap<string, RelayUser>,
		private getFileUrl: ProfileFileUrl,
		private getStreamerMode: () => boolean,
	) {}

	items(): RelayUser[] {
		return this.users.values();
	}

	clear(): void {
		this.users.clear();
	}

	get(id: string) {
		return this.users.get(id);
	}

	ingest(update: UserDAO): RelayUser {
		const existingUser = this.users.get(update.id);
		if (existingUser) {
			existingUser.update(update);
			this.users.notifyListeners();
			return existingUser;
		}
		const user = new RelayUserAuto(
			update,
			this.getFileUrl,
			this.getStreamerMode,
		);
		this.users.set(update.id, user);
		return user;
	}

	delete(id: string) {
		this.users.delete(id);
	}
}

class RelaySubscriptionCollection
	implements Collection<RelaySubscriptionDAO, RelaySubscription>
{
	collectionName: string = "subscriptions";

	constructor(
		private subscriptions: ObservableMap<string, RelaySubscription>,
		private relays: ObservableMap<string, Relay>,
		private users: ObservableMap<string, RelayUser>,
	) {}

	items(): RelaySubscription[] {
		return this.subscriptions.values();
	}

	clear(): void {
		this.subscriptions.clear();
	}

	get(id: string) {
		return this.subscriptions.get(id);
	}

	ingest(update: RelaySubscriptionDAO): RelaySubscription {
		const existingsubscription = this.subscriptions.get(update.id);
		if (existingsubscription) {
			existingsubscription.update(update);
			this.subscriptions.notifyListeners();
			return existingsubscription;
		}
		const subscription = new RelaySubscriptionAuto(
			update,
			this.relays,
			this.users,
		);
		this.subscriptions.set(update.id, subscription);
		return subscription;
	}

	delete(id: string) {
		this.subscriptions.delete(id);
	}
}

/** `since`: store clock read before the request was sent. */
export type IngestSource = { kind: "fetch"; since: number } | { kind: "push" };

/** A record's position in a listing's sort order. */
export type ListingCursor = { created: string; id: string } | { id: string };

/** A record a listing page did not return. */
export interface ListingGap {
	collection: string;
	id: string;
	since: number;
}

interface RecordMeta {
	seen: number;
	created?: string;
	updated?: string;
}

function recordKey(collectionName: string, id: string): string {
	return `${collectionName}:${id}`;
}

function serverTimestamp(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

class Store extends HasLogging {
	collections: Map<string, Collection<unknown, unknown>>;
	relationships: Map<string, Set<string>>;
	// Advances on every accepted ingest and deletion.
	private clock = 0;
	private meta = new Map<string, RecordMeta>();
	// Store clock at deletion.
	private tombstones = new Map<string, number>();

	constructor(collections: Collection<unknown, unknown>[]) {
		super();
		this.collections = new Map();
		this.relationships = new Map();
		for (const collection of collections) {
			this.collections.set(collection.collectionName, collection);
		}
		RelayInstances.set(this, "Store");
	}

	now(): number {
		return this.clock;
	}

	getCollection(collectionName: string): Collection<unknown, unknown> {
		const collection = this.collections.get(collectionName);
		if (!collection) {
			this.error("No collection found for", collectionName);
			throw new Error("No collection found for " + collectionName);
		}
		return collection;
	}

	clear() {
		const postie = PostOffice.getInstance();
		postie.beginTransaction();
		this.collections.forEach((collection) => {
			collection.clear();
		});
		this.collections.clear();
		this.relationships.clear();
		this.meta.clear();
		this.tombstones.clear();
		postie.commitTransaction();
	}

	destroy() {
		this.clear();
		this.collections = null as unknown as typeof this.collections;
		this.relationships = null as unknown as typeof this.relationships;
	}

	ingestPage<T>(
		result?: ListResult<RecordModel>,
	): (T | undefined)[] | undefined {
		return this.ingestBatch(result?.items);
	}

	ingestBatch<T>(
		records?: RecordModel[],
		source?: IngestSource,
	): (T | undefined)[] | undefined {
		if (!records) {
			return;
		}
		return records.map((record) => {
			return this.ingest(record, source);
		});
	}

	/** No source: the response to this client's own write. */
	ingest<T>(record?: RecordModel, source?: IngestSource): T | undefined {
		const postie = PostOffice.getInstance();
		postie.beginTransaction();
		const result = this._ingest<T>(
			record,
			source ?? { kind: "fetch", since: this.clock },
		);
		postie.commitTransaction();
		return result;
	}

	// Pushes arrive in server order, so only a fetch can predate a deletion.
	private isDeleted(key: string, source: IngestSource) {
		const deletedAt = this.tombstones.get(key);
		return (
			source.kind === "fetch" && deletedAt !== undefined && deletedAt > source.since
		);
	}

	private isOlder(key: string, record: RecordModel) {
		const held = this.meta.get(key)?.updated;
		const updated = serverTimestamp(record.updated);
		return !!held && !!updated && updated < held;
	}

	private _ingest<T>(record: RecordModel | undefined, source: IngestSource): T | undefined {
		if (!record) {
			return;
		}
		const key = recordKey(record.collectionName, record.id);
		if (this.isDeleted(key, source)) {
			this.debug("ignoring deleted record", key);
			return;
		}
		if (this.isOlder(key, record)) {
			this.debug("ignoring older version", key, record.updated);
			this.ingestExpanded(record, source);
			return this.collections.get(record.collectionName)?.get(record.id) as T;
		}
		let result;
		const collection = this.collections.get(record.collectionName);
		if (collection) {
			result = collection.ingest(record) as T;
			const held = this.meta.get(key);
			this.tombstones.delete(key);
			this.meta.set(key, {
				seen: ++this.clock,
				created: serverTimestamp(record.created) ?? held?.created,
				updated: serverTimestamp(record.updated) ?? held?.updated,
			});
		} else {
			this.error("No collection found for record", record);
		}
		if (hasRoot(result)) {
			const aggregate_root = result.aggregate_root;
			if (aggregate_root) {
				const pointer = record.id;
				const refs =
					this.relationships.get(aggregate_root.join(":")) || new Set<string>();
				refs.add([record.collectionName, pointer].join(":"));
				this.relationships.set(aggregate_root.join(":"), refs);
			}
		}
		if (hasPermissionParents(result)) {
			const parentList = result.permissionParents;
			for (const parent of parentList) {
				const pointer = record.id;
				const refs =
					this.relationships.get(parent.join(":")) || new Set<string>();
				refs.add([record.collectionName, pointer].join(":"));
				this.relationships.set(parent.join(":"), refs);
			}
		}
		this.ingestExpanded(record, source);
		return result;
	}

	private ingestExpanded(record: RecordModel, source: IngestSource) {
		if (!record.expand) return;
		for (const [, value] of Object.entries(record.expand)) {
			if (Array.isArray(value)) {
				this.ingestBatch(value, source);
			} else {
				this.ingest(value as RecordModel, source);
			}
		}
	}

	delete(record: RecordModel) {
		this.cascade(record.collectionName, record.id);
	}

	/** Removes a record a fetch found missing, unless seen after `since`. */
	forget(collectionName: string, id: string, since: number) {
		const meta = this.meta.get(recordKey(collectionName, id));
		if (meta && meta.seen > since) return;
		if (!this.collections.get(collectionName)?.get(id)) return;
		this.cascade(collectionName, id);
	}

	/** Held records in (`after`, `upTo` or end] not in `received` nor seen after `since`. */
	listingGaps(
		collectionName: string,
		since: number,
		received: ReadonlySet<string>,
		after: ListingCursor | undefined,
		upTo: ListingCursor | undefined,
	): ListingGap[] {
		const collection = this.collections.get(collectionName);
		if (!collection) return [];
		const gaps: ListingGap[] = [];
		for (const item of collection.items()) {
			if (!hasId(item) || received.has(item.id)) continue;
			const meta = this.meta.get(recordKey(collectionName, item.id));
			if (!meta || meta.seen > since) continue;
			if (!this.inRange(item.id, meta, after, upTo)) continue;
			gaps.push({ collection: collectionName, id: item.id, since });
		}
		return gaps;
	}

	private inRange(
		id: string,
		meta: RecordMeta,
		after: ListingCursor | undefined,
		upTo: ListingCursor | undefined,
	): boolean {
		const pastLower = after ? this.sortsAfter(after, id, meta) : true;
		const pastUpper = upTo ? this.sortsAfter(upTo, id, meta) : false;
		// Without a position, only the final page can account for it.
		if (pastLower === undefined || pastUpper === undefined) return !upTo;
		return pastLower && !pastUpper;
	}

	/** Held records not in `received` that were seen after `since`. */
	learnedSince(
		collectionName: string,
		since: number,
		received: ReadonlySet<string>,
	): string[] {
		const collection = this.collections.get(collectionName);
		if (!collection) return [];
		const ids: string[] = [];
		for (const item of collection.items()) {
			if (!hasId(item) || received.has(item.id)) continue;
			const meta = this.meta.get(recordKey(collectionName, item.id));
			if (meta && meta.seen > since) ids.push(item.id);
		}
		return ids;
	}

	private sortsAfter(cursor: ListingCursor, id: string, meta: RecordMeta) {
		if (!("created" in cursor)) return id > cursor.id;
		if (!meta.created) return undefined;
		return (
			meta.created > cursor.created ||
			(meta.created === cursor.created && id > cursor.id)
		);
	}

	graphviz() {
		let dot = "digraph G {\n";
		for (const [collectionName, collection] of this.collections) {
			//dot += `  ${collectionName} [shape=box];\n`;
			for (const record of collection.items()) {
				if (!hasId(record)) {
					this.warn("record has no id", record);
					continue;
				}
				let name = collectionName + "_" + record.id;
				if (hasName(record)) {
					name = collectionName + "_" + record.name;
				}
				dot += `  ${collectionName}_${record.id} [label="${name}"];\n`;
				if (hasId(record) && hasRoot(record)) {
					if (record.aggregate_root) {
						const [rootCollection, rootId] = record.aggregate_root;
						dot += `  ${collectionName}_${record.id} -> ${rootCollection}_${rootId};\n`;
					}
				}
				if (hasId(record) && hasPermissionParents(record)) {
					for (const parent of record.permissionParents) {
						const [parentCollection, parentId] = parent;
						dot += `  ${collectionName}_${record.id} -> ${parentCollection}_${parentId} [style=dotted];\n`;
					}
				}
			}
		}
		dot += "}";
		return dot;
	}

	cascade(collectionName: string, id: string) {
		const collection = this.collections.get(collectionName);
		const children = this.relationships.get([collectionName, id].join(":"));
		const postie = PostOffice.getInstance();
		postie.beginTransaction();

		// Delete the parent
		if (collection) {
			this.warn("cascade delete parent", collectionName, id);
			collection.delete(id);
		}
		this.relationships.delete([collectionName, id].join(":"));
		const key = recordKey(collectionName, id);
		this.tombstones.set(key, ++this.clock);
		this.meta.delete(key);

		// Process children
		for (const fqid of children || []) {
			const [childCollection, childId] = fqid.split(":");
			try {
				const childCollectionObj = this.getCollection(childCollection);
				const item = childCollectionObj.get(childId);

				if (hasPermissionParents(item)) {
					// Check if any permission parents are still valid
					const validParents = item.permissionParents.filter((parent) => {
						const [parentCollection, parentId] = parent;
						try {
							const parentItem =
								this.getCollection(parentCollection).get(parentId);
							return !!parentItem;
						} catch (error) {
							this.warn(
								"Parent collection not found during validation",
								parentCollection,
								error,
							);
							return false; // Treat missing collection as invalid parent
						}
					});

					// Only delete if NO valid permission parents remain
					if (validParents.length === 0) {
						this.warn(
							"cascade delete child (no valid permission parents)",
							childCollection,
							childId,
						);
						this.cascade(childCollection, childId);
					} else {
						this.warn(
							"preserving child with valid permission parents",
							childCollection,
							childId,
							validParents,
						);
					}
				} else {
					// Non-permission-parent objects use existing cascade logic
					this.warn("cascade delete child", childCollection, childId);
					this.cascade(childCollection, childId);
				}
			} catch (error) {
				this.warn(
					"Failed to process child during cascade",
					childCollection,
					childId,
					error,
				);
				// Continue processing other children even if one fails
			}
		}
		postie.commitTransaction();
	}
}

class RelayRoleAuto extends Auto implements RelayRole {
	users: ObservableMap<string, RelayUser>;
	roles: ObservableMap<string, RoleDAO>;
	relays: ObservableMap<string, Relay>;
	relayRole: RelayRoleDAO;

	constructor(
		relayRole: RelayRoleDAO,
		relays: ObservableMap<string, Relay>,
		users: ObservableMap<string, RelayUser>,
		roles: ObservableMap<string, RoleDAO>,
	) {
		super();
		this.users = users;
		this.roles = roles;
		this.relays = relays;
		this.relayRole = relayRole;
	}

	update(relayRole: RelayRoleDAO) {
		this.relayRole = relayRole;
		return this;
	}

	public get id() {
		return this.relayRole.id;
	}

	public get userId() {
		return this.relayRole.user;
	}

	public get user(): RelayUser {
		const user = this.users.get(this.relayRole.user);
		if (!user) {
			throw new Error(`Unable to find user: ${this.relayRole.user}`);
		}
		return user;
	}

	public get role(): Role {
		return this.roles.get(this.relayRole.role)?.name as Role;
	}

	public get relayId(): string {
		return this.relayRole.relay;
	}

	public get relay(): Relay {
		const relay = this.relays.get(this.relayRole.relay);
		if (!relay) {
			throw new Error(
				`invalid role: unable to find relay ${this.relayRole.relay} on role ${this.relayRole.id}`,
			);
		}
		return relay;
	}

	public get aggregate_root(): [string, string] {
		return ["relays", this.relayRole.relay];
	}

	public get permissionParents(): [string, string][] {
		return [["users", this.relayRole.user]];
	}
}

class FolderRoleAuto extends Auto implements FolderRole {
	constructor(
		private folderRole: FolderRoleDAO,
		private remoteFolders: ObservableMap<string, RemoteFolder>,
		private users: ObservableMap<string, RelayUser>,
		private roles: ObservableMap<string, RoleDAO>,
	) {
		super();
	}

	update(folderRole: FolderRoleDAO) {
		this.folderRole = folderRole;
		return this;
	}

	public get id() {
		return this.folderRole.id;
	}

	public get userId() {
		return this.folderRole.user;
	}

	public get user(): RelayUser {
		const user = this.users.get(this.folderRole.user);
		if (!user) {
			throw new Error(`Unable to find user: ${this.folderRole.user}`);
		}
		return user;
	}

	public get role(): Role {
		return this.roles.get(this.folderRole.role)?.name as Role;
	}

	public get sharedFolderId(): string {
		return this.folderRole.shared_folder;
	}

	public get sharedFolder(): RemoteSharedFolder {
		const folder = this.remoteFolders.get(this.folderRole.shared_folder);
		if (!folder) {
			throw new Error(
				`invalid role: unable to find folder ${this.folderRole.shared_folder} on role ${this.folderRole.id}`,
			);
		}
		return folder;
	}

	public get aggregate_root(): [string, string] {
		return ["shared_folders", this.folderRole.shared_folder];
	}

	public get permissionParents(): [string, string][] {
		return [["shared_folders", this.folderRole.shared_folder]];
	}
}

class RelayInvitationAuto implements RelayInvitation {
	relayInvitation: RelayInvitationDAO;
	roles: ObservableMap<string, RoleDAO>;
	relays: ObservableMap<string, Relay>;

	constructor(
		relayInvitation: RelayInvitationDAO,
		relays: ObservableMap<string, Relay>,
		roles: ObservableMap<string, RoleDAO>,
	) {
		this.relayInvitation = relayInvitation;
		this.roles = roles;
		this.relays = relays;
	}

	update(relayInvitation: RelayInvitationDAO) {
		this.relayInvitation = relayInvitation;
		return this;
	}

	public get key() {
		return this.relayInvitation.key;
	}

	public get id() {
		return this.relayInvitation.id;
	}

	public get role(): Role {
		return this.roles.get(this.relayInvitation.role)?.name as Role;
	}

	public get relayId(): string {
		return this.relayInvitation.relay;
	}

	public get relay(): Relay {
		const relay = this.relays.get(this.relayInvitation.relay);
		if (!relay) {
			throw new Error("invalid invitation");
		}
		return relay;
	}

	public get enabled(): boolean {
		return this.relayInvitation.enabled;
	}

	public get aggregate_root() {
		return ["relays", this.relayInvitation.relay];
	}
}

interface RelaySubscriptionDAO extends RecordModel {
	id: string;
	active: boolean;
	user: string;
	relay: string;
	stripe_cancel_at: number;
	stripe_quantity: number;
	token: string;
}

export class RelaySubscriptionAuto
	extends Observable<RelaySubscription>
	implements RelaySubscription
{
	constructor(
		private subscription: RelaySubscriptionDAO,
		private relays: ObservableMap<string, Relay>,
		private users: ObservableMap<string, RelayUser>,
	) {
		super();
	}

	update(subscription: RelaySubscriptionDAO): RelaySubscription {
		this.subscription = subscription;
		this.notifyListeners();
		return this;
	}

	public get id() {
		return this.subscription.id;
	}

	public get token() {
		return this.subscription.token;
	}

	public get active() {
		return this.subscription.active;
	}

	public get user(): RelayUser {
		const user = this.users.get(this.subscription.user);
		if (!user) {
			throw new Error("invalid subscription");
		}
		return user;
	}

	public get relayId() {
		return this.subscription.relay;
	}

	public get relay(): Relay {
		const relay = this.relays.get(this.subscription.relay);
		if (!relay) {
			throw new Error("invalid subscription");
		}
		return relay;
	}

	public get stripe_cancel_at() {
		return this.subscription.stripe_cancel_at;
	}

	public get cancelAt(): Date | null {
		return this.subscription.stripe_cancel_at !== 0
			? new Date(this.subscription.stripe_cancel_at * 1000)
			: null;
	}

	public get quantity() {
		return this.subscription.stripe_quantity;
	}

	public get aggregate_root() {
		return ["relays", this.subscription.relay];
	}

	public get permissionParents(): [string, string][] {
		return [["users", this.subscription.user]];
	}
}

class RelayAuto
	extends Observable<Relay>
	implements Relay, hasPermissionParents
{
	constructor(
		private relay: RelayDAO,
		private relayRoles: ObservableMap<string, RelayRole>,
		private relayInvitations: ObservableMap<string, RelayInvitation>,
		private remoteFolders: ObservableMap<string, RemoteFolder>,
		private _subscriptions: ObservableMap<string, RelaySubscription>,
		private storageQuotas: ObservableMap<string, StorageQuota>,
		private providers: ObservableMap<string, Provider>,
		private user: RelayUser,
	) {
		super();
	}

	update(update: RelayDAO): Relay {
		this.relay = update;
		this.notifyListeners();
		return this;
	}

	public get cta() {
		return this.relay.cta;
	}

	public get plan() {
		return this.relay.plan;
	}

	public get id() {
		return this.relay.id;
	}

	public get guid() {
		return this.relay.guid;
	}

	public get name() {
		return this.relay.name;
	}

	public set name(value: string) {
		this.relay.name = value;
	}

	public get version() {
		return this.relay.version;
	}

	public get userLimit() {
		return this.relay.user_limit;
	}

	public get role(): Role {
		const isCreator = this.relay.creator === this.user.id;
		const role = this.relayRoles.find(
			(role) => role.relayId === this.relay.id && role.userId === this.user.id,
		)?.role;
		if (role) {
			return role;
		}
		this.warn("couldn't find role", this.relay.id, this.user, isCreator);
		return isCreator ? "Owner" : "Member";
	}

	public get owner() {
		return this.role === "Owner";
	}

	public get invitation() {
		return this.relayInvitations.find(
			(invite) => invite.relay.id === this.relay.id,
		);
	}

	public get storageQuota(): StorageQuota | undefined {
		return this.storageQuotas.find(
			(storageQuota) => storageQuota.id === this.relay.storage_quota,
		);
	}

	public get storageQuotaId(): string {
		return this.relay.storage_quota;
	}

	public get folders(): ObservableMap<string, RemoteFolder> {
		return this.remoteFolders.filter((folder) => {
			const onRelay = folder.relayId === this.id;
			const hasPermissionParents = folder.permissionParents.length > 0;
			return onRelay && hasPermissionParents;
		});
	}

	public get subscriptions(): ObservableMap<string, RelaySubscription> {
		return this._subscriptions.filter(
			(subscription) => subscription.relayId === this.id,
		);
	}

	public get permissionParents(): [string, string][] {
		const id = this.relayRoles.find((role) => {
			return role.relayId === this.id && role.userId === this.user.id;
		})?.id;
		if (id) {
			return [["relay_roles", id]];
		}
		return [];
	}

	public get provider(): Provider | undefined {
		if (this.relay.provider) {
			return this.providers.get(this.relay.provider);
		}
	}

	public get providerId(): string | undefined {
		return this.relay.provider;
	}
}

/** The collection streams every client keeps open, with their expands. */
const REALTIME_COLLECTIONS = [
	{
		name: "relays",
		expand: [
			"relay_invitations_via_relay",
			"shared_folders_via_relay",
			"shared_folders_via_relay.creator",
			"subscriptions_via_relay",
			"subscriptions_via_relay.relay",
			"subscriptions_via_relay.relay.storage_quota",
			"creator",
		],
	},
	{ name: "relay_invitations", expand: ["relay"] },
	{ name: "providers", expand: [] },
	{ name: "relay_roles", expand: ["user", "relay", "role"] },
	{ name: "shared_folders", expand: ["relay", "creator"] },
	{
		name: "shared_folder_roles",
		expand: ["user", "shared_folder", "role"],
	},
	{ name: "subscriptions", expand: ["user", "relay"] },
];

export class RelayManager extends HasLogging {
	providers: ObservableMap<string, Provider>;
	relays: ObservableMap<string, Relay>;
	relayRoles: ObservableMap<string, RelayRole>;
	folderRoles: ObservableMap<string, FolderRole>;
	relayInvitations: ObservableMap<string, RelayInvitation>;
	users: ObservableMap<string, RelayUser>;
	roles: ObservableMap<string, RoleDAO>;
	remoteFolders: ObservableMap<string, RemoteFolder>;
	subscriptions: ObservableMap<string, RelaySubscription>;
	storageQuotas: ObservableMap<string, StorageQuota>;
	authUser?: AuthModel;
	user?: RelayUser;
	store?: Store;
	policyManager?: IPolicyManager;
	_offLoginManager: Unsubscriber;
	_offFeatureFlags: Unsubscriber;
	private _isSubscribed = false;
	private remoteAccessRefreshTimer: number | null = null;
	private _subscribing?: Promise<boolean>;
	private _subscriptionGeneration = 0;
	private _subscriptionRetry?: number;
	private _subscriptionRetryDelay = 1_000;
	private _rolesHydrated = false;
	// Private folders this client created whose creator grant has not arrived
	// yet. The server writes that grant itself and delivers it over the
	// realtime feed, not in the create response, so until the first role record
	// for this user on the folder is ingested the creator stands in for it.
	private pendingCreatorGrants = new Set<string>();
	private _offFolderRoles?: () => void;
	private pb: PocketBase | null;
	destroyed = false;
	private getProfileFileUrl: ProfileFileUrl = (record, filename, options) =>
		this.pb?.files.getUrl(record, filename, options) || "";
	private getStreamerMode = () =>
		FeatureFlagManager.getInstance().getFlag("enableStreamerMode");

	constructor(private loginManager: LoginManager) {
		super();
		this.pb = this.loginManager.pb;

		// Build the NodeLists
		this.users = new ObservableMap<string, RelayUser>("users");
		this.relays = new ObservableMap<string, Relay>("relays");
		this.providers = new ObservableMap<string, Provider>("providers");
		this.remoteFolders = new ObservableMap<string, RemoteFolder>(
			"remote folders",
		);
		this.relayInvitations = new ObservableMap<string, RelayInvitation>(
			"relay invitations",
		);
		this.relayRoles = new ObservableMap<string, RelayRole>("relay roles");
		this.folderRoles = new ObservableMap<string, FolderRole>("folder roles");
		this.roles = new ObservableMap<string, RoleDAO>("roles");
		seedKnownRoles(this.roles);
		this.subscriptions = new ObservableMap<string, RelaySubscription>(
			"subscriptions",
		);
		this.storageQuotas = new ObservableMap<string, StorageQuota>(
			"storage quotas",
		);

		// Subscribe to logout/login
		this._offLoginManager = this.loginManager.on(() => {
			if (this.loginManager.loggedIn) {
				this.login();
			} else {
				this.logout();
			}
		});
		this._offFeatureFlags = FeatureFlagManager.getInstance().on(() => {
			this.users.notifyListeners();
			this.roles.notifyListeners();
		});
		this._offFolderRoles = this.folderRoles.on(() => {
			this.settlePendingCreatorGrants();
		});

		// XXX this is so akward that the class behaves poorly if a user is unset.
		this.setUser();

		if (!this.user) {
			return;
		}

		RelayInstances.set(this, "RelayManager");

		this.buildGraph();
		void this.subscribe();
		void this.update();
	}

	buildGraph() {
		if (!this.user) {
			return;
		}
		if (!this.pb) {
			console.warn("no pb!");
			return;
		}
		if (this.store) {
			return;
		}
		// Build the AdapterGraph
		const roleCollection = new RoleCollection(this.roles);
		const userCollection = new UserCollection(
			this.users,
			this.getProfileFileUrl,
			this.getStreamerMode,
		);
		const providerCollection = new ProviderCollection(this.providers);
		const relayCollection = new RelayCollection(
			this.relays,
			this.relayRoles,
			this.relayInvitations,
			this.remoteFolders,
			this.subscriptions,
			this.storageQuotas,
			this.providers,
			this.user,
		);
		const relayRolesCollection = new RelayRolesCollection(
			this.relayRoles,
			this.relays,
			this.remoteFolders,
			this.users,
			this.roles,
		);
		const folderRolesCollection = new FolderRolesCollection(
			this.folderRoles,
			this.remoteFolders,
			this.users,
			this.roles,
		);
		const relayInvitationsCollection = new RelayInvitationsCollection(
			this.relayInvitations,
			this.relays,
			this.roles,
		);
		const sharedFolderCollection = new RemoteFolderCollection(
			this.remoteFolders,
			this.relays,
			this.folderRoles,
			this.relayRoles,
			this.users,
			this.user,
		);
		const subscriptionCollection = new RelaySubscriptionCollection(
			this.subscriptions,
			this.relays,
			this.users,
		);
		const storageQuotaCollection = new StorageQuotaCollection(
			this.subscribeRecord.bind(this),
			this.storageQuotas,
			this.relays,
		);
		this.store = new Store([
			roleCollection,
			userCollection,
			relayCollection,
			relayRolesCollection,
			folderRolesCollection,
			relayInvitationsCollection,
			sharedFolderCollection,
			subscriptionCollection,
			storageQuotaCollection,
			providerCollection,
		]);

		// Initialize policy manager after store is built
		this.policyManager = new PolicyManager(this);
	}

	public getCollectionMapByName(
		name: string,
	): RelayCollectionMap | undefined {
		// TODO don't hardcode this
		switch (name) {
			case "folder_roles":
				return this.folderRoles;
			case "relay_roles":
				return this.relayRoles;
			case "shared_folders":
				return this.remoteFolders;
			case "relays":
				return this.relays;
			case "storage_quotas":
				return this.storageQuotas;
			case "subscriptions":
				return this.subscriptions;
			default:
				console.warn(`Unknown collection name: ${name}`);
				return undefined;
		}
	}

	setUser() {
		this.authUser = this.pb?.authStore.model;
		if (this.authUser) {
			const authUser = this.authUser as UserDAO;
			if (this.user?.id === authUser.id) {
				this.user.update(authUser);
			} else {
				this.user = new RelayUserAuto(
					authUser,
					this.getProfileFileUrl,
					this.getStreamerMode,
				);
			}
			this.users.set(this.user.id, this.user);
		}
	}

	login() {
		if (this.authUser && this.authUser == this.pb?.authStore.model) {
			return;
		}
		this.setUser();
		this.buildGraph();
		void this.subscribe();
		void this.update();
	}

	logout() {
		this.clearRemoteAccessRefreshTimer();
		this.invalidateRegistration();
		this.store?.clear();
		this.user = undefined;
		this.store = undefined;
		this._rolesHydrated = false;
	}

	getFolderRoleOptions(relayId: string, userId: string): RoleDAO[] {
		const relayRole = this.relayRoles.find(
			(role) => role.relayId === relayId && role.userId === userId,
		)?.role;
		return offeredFolderRoles(this.roles.values(), relayRole);
	}

	async rotateKey(relayInvitation: RelayInvitation): Promise<RelayInvitation> {
		if (!this.pb) {
			throw new Error("missing pocketbase");
		}
		return this.pb
			.send("/api/rotate-key", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ id: relayInvitation.id }),
			})
			.then((invitation: RelayInvitationDAO) => {
				const invite = this.store?.ingest<RelayInvitation>(invitation);
				if (!invite) {
					throw new Error("unable to rotate key");
				}
				return invite;
			});
	}

	async toggleRelayInvitation(
		relayInvitation: RelayInvitation,
		value: boolean,
	): Promise<RelayInvitation> {
		if (!this.pb) {
			throw new Error("missing pocketbase");
		}
		return this.pb
			.collection("relay_invitations")
			.update<RelayInvitationDAO>(relayInvitation.id, {
				enabled: value,
			})
			.then((invitation) => {
				const invite = this.store?.ingest<RelayInvitation>(invitation);
				if (!invite) {
					throw new Error("unable to toggle invitation enable");
				}
				return invite;
			});
	}

	async getRelayInvitation(relay: Relay): Promise<RelayInvitation | undefined> {
		if (!this.pb) return undefined;
		const relayInvitation = this.relayInvitations.find((invite) => {
			return invite.relayId === relay.id;
		});
		if (relayInvitation) {
			return relayInvitation;
		}
		const since = this.store?.now() ?? 0;
		return this.pb
			.collection("relay_invitations")
			.getList<RelayInvitationDAO>(0, 200)
			.then((invitations) => {
				invitations.items.forEach((invite) => {
					this.store?.ingest(invite, { kind: "fetch", since });
				});
				const invite = this.relayInvitations.find((invite) => {
					return invite.relayId === relay.id;
				});
				if (invite) {
					return invite;
				}
				return;
			});
	}

	async getSubscriptionToken(subscription: RelaySubscription): Promise<string> {
		if (!this.pb || !this.pb.authStore.isValid) {
			throw new Error("Auth is not valid");
		}
		const url = `/api/subscription/${subscription.id}/token`;
		const response = (await this.pb.send(url, {
			method: "POST",
		})) as unknown;
		if (response !== 200) {
			throw new Error("Token API failed");
		}
		return (response as unknown as { json(): Record<string, string> }).json()[
			"token"
		];
	}

	_handleEvent = (
		collectionName: string,
		e: RecordSubscription<RecordModel>,
	) => {
		this.debug(`[Event]: ${collectionName}`, e.action, e.record);
		if (e.action === "delete") {
			this.store?.delete(e.record);
		} else {
			this.store?.ingest(e.record, { kind: "push" });
		}
		this.queueRemoteAccessRefresh(collectionName);
	};

	private queueRemoteAccessRefresh(collectionName: string): void {
		if (
			collectionName !== "relay_roles" &&
			collectionName !== "shared_folder_roles" &&
			collectionName !== "shared_folders" &&
			collectionName !== "relays"
		) {
			return;
		}
		if (this.remoteAccessRefreshTimer !== null) {
			return;
		}
		this.remoteAccessRefreshTimer = window.setTimeout(() => {
			this.remoteAccessRefreshTimer = null;
			if (this.destroyed) return;
			this.update().catch((error) => {
				this.warn("failed to refresh remote access state", error);
			});
		}, 250);
	}

	private clearRemoteAccessRefreshTimer(): void {
		if (this.remoteAccessRefreshTimer === null) {
			return;
		}
		window.clearTimeout(this.remoteAccessRefreshTimer);
		this.remoteAccessRefreshTimer = null;
	}

	private registrationIsCurrent(
		pb: PocketBase,
		generation: number,
	): boolean {
		return (
			!this.destroyed &&
			this.pb === pb &&
			this._subscriptionGeneration === generation
		);
	}

	private invalidateRegistration(): void {
		this._subscriptionGeneration += 1;
		this._subscribing = undefined;
		this._isSubscribed = false;
		this.cancelSubscriptionRetry(true);
	}

	private cancelSubscriptionRetry(resetDelay = false): void {
		if (this._subscriptionRetry !== undefined) {
			window.clearTimeout(this._subscriptionRetry);
			this._subscriptionRetry = undefined;
		}
		if (resetDelay) {
			this._subscriptionRetryDelay = 1_000;
		}
	}

	private scheduleSubscriptionRetry(
		pb: PocketBase,
		generation: number,
	): void {
		if (
			this._subscriptionRetry !== undefined ||
			!this.registrationIsCurrent(pb, generation)
		) {
			return;
		}
		const delay = this._subscriptionRetryDelay;
		this._subscriptionRetryDelay = Math.min(delay * 2, 60_000);
		this._subscriptionRetry = window.setTimeout(() => {
			this._subscriptionRetry = undefined;
			if (
				this.registrationIsCurrent(pb, generation) &&
				pb.authStore.isValid
			) {
				void this.subscribe();
			}
		}, delay);
	}

	/**
	 * Keep this client's realtime feed registered on a live SSE stream.
	 *
	 * Resolves true once every collection stream, and every per-record
	 * subscription held by the store, is registered on a connected stream.
	 * A call while the feed is healthy is a no-op, and a call while an
	 * attempt is already in flight shares that attempt.
	 *
	 * The PocketBase client gives up on its stream for good when the very
	 * first connection attempt fails. It keeps the listener closures, and its
	 * subscribe() stacks closures per topic without dedup, so a registration
	 * first wipes the client's subscription map; otherwise every event would
	 * be handled twice.
	 */
	subscribe(): Promise<boolean> {
		if (this._subscribing) {
			return this._subscribing;
		}
		const pb = this.pb;
		if (
			!pb ||
			!pb.authStore.isValid ||
			pb.authStore.model?.id === undefined
		) {
			this.cancelSubscriptionRetry(true);
			this.warn("unable to subscribe, pocketbase client is not ready");
			return Promise.resolve(false);
		}
		if (this._isSubscribed && pb.realtime.isConnected) {
			this.cancelSubscriptionRetry(true);
			return Promise.resolve(true);
		}
		this.cancelSubscriptionRetry();
		const generation = this._subscriptionGeneration;
		const attempt = this._register(pb, generation)
			.catch((error) => {
				if (this.registrationIsCurrent(pb, generation)) {
					this.warn("realtime registration failed", error);
					this._isSubscribed = false;
				}
				return false;
			})
			.then((healthy) => {
				if (!this.registrationIsCurrent(pb, generation)) return false;
				if (healthy) {
					this.cancelSubscriptionRetry(true);
				} else {
					this.scheduleSubscriptionRetry(pb, generation);
				}
				return healthy;
			})
			.finally(() => {
				if (this._subscribing === attempt) {
					this._subscribing = undefined;
				}
			});
		this._subscribing = attempt;
		return attempt;
	}

	private async _register(
		pb: PocketBase,
		generation: number,
	): Promise<boolean> {
		if (this._isSubscribed) {
			this.log("realtime feed is down, reconnecting");
		}
		await pb.realtime.unsubscribe();
		if (!this.registrationIsCurrent(pb, generation)) {
			return false;
		}
		this._isSubscribed = true;
		const results = await Promise.allSettled(
			REALTIME_COLLECTIONS.map((collection) =>
				pb
					.collection(collection.name)
					.subscribe("*", (e) => this._handleEvent(collection.name, e), {
						expand: collection.expand.join(","),
						fetch: customFetch,
					}),
			),
		);
		if (!this.registrationIsCurrent(pb, generation)) {
			return false;
		}
		const failure = results.find(
			(result): result is PromiseRejectedResult =>
				result.status === "rejected",
		);
		if (failure) {
			this.warn("realtime subscribe failed", failure.reason);
			this._isSubscribed = false;
			return false;
		}
		try {
			await this.resubscribeRecords(pb, generation);
		} catch (error) {
			if (this.registrationIsCurrent(pb, generation)) {
				this.warn("realtime record subscribe failed", error);
				this._isSubscribed = false;
			}
			return false;
		}
		const healthy =
			this.registrationIsCurrent(pb, generation) &&
			pb.realtime.isConnected;
		if (!healthy && this.registrationIsCurrent(pb, generation)) {
			this._isSubscribed = false;
		}
		return healthy;
	}

	/**
	 * Tear down every PocketBase realtime subscription and close the SSE
	 * stream. Called from the network offline handler to stop PB's infinite
	 * reconnect loop while the browser reports no connectivity.
	 *
	 * pb.realtime.unsubscribe() wipes PB's entire subscriptions map,
	 * including per-record subscriptions held by tagged records in the
	 * store. online() rebuilds both layers.
	 */
	offline(): void {
		if (!this.pb) return;
		this.clearRemoteAccessRefreshTimer();
		this.invalidateRegistration();
		void this.pb.realtime.unsubscribe();
	}

	/**
	 * Rebuild all PocketBase realtime state after coming back online:
	 * register every stream afresh, then refresh the store contents via a
	 * full list fetch.
	 */
	async online(): Promise<void> {
		await this.subscribe();
		await this.update();
	}

	/**
	 * Scan every Store collection for records implementing
	 * HasRecordSubscription and (re)install their per-record realtime
	 * subscriptions. Safe to call repeatedly; each record's existing
	 * subscription handle is released before a fresh one is installed.
	 */
	private async resubscribeRecords(
		pb: PocketBase,
		generation: number,
	): Promise<void> {
		if (!this.store?.collections) return;
		for (const collection of this.store.collections.values()) {
			for (const item of collection.items()) {
				if (!this.registrationIsCurrent(pb, generation)) return;
				if (!hasRecordSubscription(item)) continue;
				try {
					item.offRecordSubscription?.();
				} catch (e) {
					this.debug("stale record unsubscribe failed", e);
				}
				const unsubscribe = await this.subscribeRecord(
					item.collectionName,
					item.id,
					[],
				);
				if (!this.registrationIsCurrent(pb, generation)) {
					unsubscribe?.();
					return;
				}
				item.offRecordSubscription = unsubscribe;
			}
		}
	}

	async subscribeRecord(
		collectionName: string,
		recordId: string,
		expand: string[],
	): Promise<Unsubscriber | undefined> {
		if (
			!this.pb ||
			!this.pb.authStore.isValid ||
			this.pb.authStore.model?.id === undefined
		) {
			this.warn("unable to subscribe, pocketbase client is not ready");
			return;
		}
		return this.pb
			.collection(collectionName)
			.subscribe(recordId, (e) => this._handleEvent(collectionName, e), {
				expand: expand.join(","),
				fetch: customFetch,
			});
	}

	async refreshRemoteFolder(remoteFolder: RemoteFolder) {
		await this.refreshRecord(
			"shared_folders",
			remoteFolder.id,
			"shared_folder_roles_via_shared_folder",
		);
	}

	async refreshRelay(relay: Relay) {
		await this.refreshRecord(
			"relays",
			relay.id,
			"relay_roles_via_relay,shared_folders_via_relay,storage_quota",
		);
	}

	private async refreshRecord(collection: string, id: string, expand: string) {
		const pb = this.pb;
		const store = this.store;
		if (
			!pb ||
			!pb.authStore.isValid ||
			pb.authStore.model?.id === undefined ||
			!store
		) {
			return;
		}
		const since = store.now();
		let record: RecordModel;
		try {
			record = await pb.collection(collection).getOne(id, { expand });
		} catch (error) {
			if ((error as { status?: number }).status === 404) {
				// A signed-out request also gets 404.
				if ((await this.refreshSelf()) && this.store === store) {
					store.forget(collection, id, since);
				}
				return;
			}
			throw error;
		}
		if (!this.destroyed && this.store === store) {
			store.ingest(record, { kind: "fetch", since });
		}
	}

	// Cursor, not offset, so a deletion between pages cannot skip a record.
	private async listCollection(
		collection: string,
		options: { expand?: string; order: "created" | "id" },
	): Promise<ListingGap[]> {
		const gaps: ListingGap[] = [];
		const receivedAll = new Set<string>();
		let firstSince: number | undefined;
		const cursorOf = (record: RecordModel): ListingCursor =>
			options.order === "created"
				? { created: record.created, id: record.id }
				: { id: record.id };
		let last: RecordModel | undefined;
		for (;;) {
			const pb = this.pb;
			const store = this.store;
			if (this.destroyed || !pb || !store) return [];
			let filter = "";
			if (last && options.order === "created") {
				filter = pb.filter(
					"created > {:created} || (created = {:created} && id > {:id})",
					{ created: last.created, id: last.id },
				);
			} else if (last) {
				filter = pb.filter("id > {:id}", { id: last.id });
			}
			const since = store.now();
			firstSince ??= since;
			const page = await pb
				.collection(collection)
				.getList<RecordModel>(1, undefined, {
					sort: options.order === "created" ? "created,id" : "id",
					filter,
					expand: options.expand,
					skipTotal: true,
				});
			if (this.destroyed || this.store !== store) return [];
			const received = new Set<string>();
			for (const record of page.items) {
				received.add(record.id);
				receivedAll.add(record.id);
				store.ingest(record, { kind: "fetch", since });
			}
			const end = page.items.length < page.perPage;
			const next = page.items[page.items.length - 1];
			// A server ignoring the cursor would repeat the page forever.
			if (!end && next && last && next.id === last.id) return gaps;
			gaps.push(
				...store.listingGaps(
					collection,
					firstSince,
					received,
					last && cursorOf(last),
					end || !next ? undefined : cursorOf(next),
				),
			);
			if (end || !next) break;
			last = next;
		}
		const suspects =
			firstSince === undefined
				? []
				: this.store?.learnedSince(collection, firstSince, receivedAll) ?? [];
		return [...gaps, ...(await this.refetchMissing(collection, suspects, options.expand))];
	}

	/** Fetches `ids` by id; returns those the server no longer has. */
	private async refetchMissing(
		collection: string,
		ids: string[],
		expand: string | undefined,
	): Promise<ListingGap[]> {
		const pb = this.pb;
		const store = this.store;
		if (!ids.length || this.destroyed || !pb || !store) return [];
		const since = store.now();
		const params: Record<string, string> = {};
		const filter = ids
			.map((id, i) => {
				params[`id${i}`] = id;
				return `id = {:id${i}}`;
			})
			.join(" || ");
		const records = await pb.collection(collection).getFullList<RecordModel>({
			filter: pb.filter(filter, params),
			expand,
		});
		if (this.destroyed || this.store !== store) return [];
		const found = new Set<string>();
		for (const record of records) {
			found.add(record.id);
			store.ingest(record, { kind: "fetch", since });
		}
		return ids
			.filter((id) => !found.has(id))
			.map((id) => ({ collection, id, since }));
	}

	/**
	 * Whether every relay-role and folder-role record the server holds for
	 * this user has been fetched at least once this session. Before that, a
	 * role missing from the store may simply not have arrived, so only a
	 * present record is evidence of anything; afterwards absence is real,
	 * and the realtime subscription keeps the store current.
	 */
	get rolesHydrated(): boolean {
		return this._rolesHydrated;
	}

	async update() {
		const authenticated =
			!!this.pb &&
			this.pb.authStore.isValid &&
			this.pb.authStore.model?.id !== undefined;
		const store = this.store;
		if (!authenticated || !store) return;

		const [signedIn, ...listings] = await Promise.all([
			this.refreshSelf(),
			this.listCollection("relays", { expand: "storage_quota", order: "created" }),
			// The relay must follow its role to be removed with it.
			this.listCollection("relay_roles", {
				expand: "user,role,relay",
				order: "created",
			}),
			this.listCollection("providers", { order: "id" }),
			this.listCollection("relay_invitations", { order: "created" }),
			this.listCollection("shared_folders", {
				expand: "relay,creator",
				order: "created",
			}),
			this.listCollection("shared_folder_roles", {
				expand: "user,role,shared_folder",
				order: "created",
			}),
			this.listCollection("subscriptions", {
				expand: "relay,user",
				order: "created",
			}),
		]);
		// Signed-out listings come back empty, not refused.
		if (this.destroyed || this.store !== store || !signedIn) return;
		// After every page, so a replacement is held before what it replaces goes.
		for (const gap of listings.flat()) {
			store.forget(gap.collection, gap.id, gap.since);
		}
		if (!this._rolesHydrated) {
			this._rolesHydrated = true;
			// Shared folders derive their role-policy answers on role-map
			// notifications. Nothing in the maps changed, but a missing role
			// just became evidence, so wake them to re-derive.
			this.relayRoles.notifyListeners();
			this.folderRoles.notifyListeners();
		}
	}

	/** Whether the server returned the signed-in user's own record. */
	private async refreshSelf(): Promise<boolean> {
		const pb = this.pb;
		const store = this.store;
		const userId = pb?.authStore.model?.id as string | undefined;
		if (!pb || !store || !userId) return false;
		const since = store.now();
		const users = await pb.collection("users").getFullList<RecordModel>({
			filter: pb.filter("id = {:id}", { id: userId }),
		});
		if (this.destroyed || this.store !== store) return false;
		store.ingestBatch(users, { kind: "fetch", since });
		return users.some((user) => user.id === userId);
	}

	async acceptInvitation(shareKey: string): Promise<Relay> {
		if (!this.pb) throw new Error("Failed to accept invitation");
		const response = (await this.pb
			.send("/api/accept-invitation", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					key: shareKey,
				}),
			})
			.catch((response) => {
				throw response;
			})) as RecordModel;
		this.debug("[InviteAccept]", response);
		const relay = this.store?.ingest<Relay>(response);
		if (!relay) {
			throw new Error("Failed to accept invitation");
		}
		return relay;
	}

	async createRelay(name: string): Promise<Relay> {
		const guid = uuid();
		const record = await this.pb?.collection("relays").create<RelayDAO>(
			{
				guid: guid,
				name: name,
				path: null,
			},
			{
				expand:
					"relay_roles_via_relay,relay_invitations_via_relay,storage_quota",
			},
		);
		if (!record) {
			throw new Error("Failed to create Relay");
		}
		if (!this.user) {
			throw new Error("Not Logged In");
		}
		const relay = this.store?.ingest<Relay>(record);
		if (!relay) {
			throw new Error("Failed to create relay");
		}
		return relay;
	}

	async createSelfHostedRelay(
		url?: string,
		providerId?: string,
		organizationId?: string,
	): Promise<Relay> {
		if (!this.pb) {
			throw new Error("Not connected to relay service");
		}

		// Prepare request body - either url for new host or provider for existing
		const requestBody: {
			url?: string;
			provider?: string;
			organization?: string;
		} = {};
		if (providerId) {
			requestBody.provider = providerId;
		} else if (url) {
			requestBody.url = url;
		} else {
			throw new Error("Either URL or provider ID must be provided");
		}

		// Add organization if provided
		if (organizationId) {
			requestBody.organization = organizationId;
		}

		// Call the self-host endpoint
		const response: unknown = await this.pb.send(
			"/api/collections/relays/self-host",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(requestBody),
			},
		);

		// Ingest the response into the store
		const relay = this.store?.ingest<Relay>(response as RecordModel);
		if (!relay) {
			throw new Error("Failed to create self-hosted relay");
		}

		return relay;
	}

	async updateRelay(relay: Relay): Promise<Relay> {
		if (!this.pb) throw new Error("Failed to update relay");
		const record = await this.pb
			.collection("relays")
			.update<RelayDAO>(relay.id, {
				name: relay.name.trim(),
			});
		const updated = this.store?.ingest<Relay>(record);
		if (!updated) {
			throw new Error("Failed to update relay");
		}
		return updated;
	}

	async deleteRemote(remoteFolder: RemoteSharedFolder): Promise<boolean> {
		if (!this.pb) throw new Error("Failed to delete folder");
		this.requireUserPermission(["folder", "delete"], remoteFolder, "You cannot delete this shared folder.");
		await this.pb.collection("shared_folders").delete(remoteFolder.id);
		// Reconcile before returning; the realtime deletion may arrive later.
		this.store?.cascade("shared_folders", remoteFolder.id);
		return true;
	}

	async createRemoteFolder(
		guid: string,
		name: string,
		relay: Relay,
		isPrivate: boolean = false,
	): Promise<RemoteFolder> {
		if (!this.pb) throw new Error("Failed to create folder");
		this.requireUserPermission(["relay", "create_folder"], relay, "You cannot share folders on this relay.");
		const record = await this.pb
			.collection("shared_folders")
			.create<RemoteFolderDAO>(
				{
					name,
					guid,
					relay: relay.id,
					creator: this.user?.id,
					private: isPrivate,
				},
				{ expand: "relay" },
			);
		const folder = this.store?.ingest<RemoteFolder>(record);
		if (!folder) {
			throw new Error("Failed to create folder");
		}
		if (isPrivate) {
			this.expectCreatorGrant(folder);
		}
		return folder;
	}

	// Called when this client has just created a private folder: its creator
	// grant is on its way from the server. Clears itself when the first role
	// record for this user on the folder arrives, whatever that record says.
	expectCreatorGrant(folder: RemoteFolder): void {
		this.pendingCreatorGrants.add(folder.id);
		this.settlePendingCreatorGrants();
	}

	hasPendingCreatorGrant(folderId: string): boolean {
		// Listener delivery is deferred, so settle against the records as they
		// stand right now before answering.
		this.settlePendingCreatorGrants();
		return this.pendingCreatorGrants.has(folderId);
	}

	private settlePendingCreatorGrants(): void {
		if (this.pendingCreatorGrants.size === 0) return;
		const userId = this.user?.id;
		for (const folderId of this.pendingCreatorGrants) {
			const arrived = this.folderRoles.find(
				(role) => role.sharedFolderId === folderId && role.userId === userId,
			);
			if (arrived) {
				this.pendingCreatorGrants.delete(folderId);
			}
		}
	}

	async destroyRelay(relay: Relay): Promise<boolean> {
		this.store?.cascade("relays", relay.id);
		await this.pb?.collection("relays").delete(relay.id);
		return true;
	}

	async leaveRelay(relay: Relay): Promise<void> {
		const role = this.relayRoles.find((role) => {
			return role.userId === this.user?.id && role.relayId === relay.id;
		});
		if (role) {
			await this.pb?.collection("relay_roles").delete(role.id);
		} else {
			this.warn("No role found to leave relay");
		}
		this.store?.cascade("relays", relay.id);
	}

	async kick(relay_role: RelayRole) {
		return this.pb?.collection("relay_roles").delete(relay_role.id);
	}

	async updateRelayRole(
		relayRole: RelayRole,
		roleName: Role,
	): Promise<RelayRole> {
		if (!this.pb) throw new Error("Failed to update relay role");
		const newRole = offeredRelayRoles(this.roles.values()).find(
			(role) => role.name === roleName,
		);
		if (!newRole) {
			throw new Error("This role is not available for relay membership.");
		}
		const record = await this.pb
			.collection("relay_roles")
			.update<RelayRoleDAO>(relayRole.id, {
				role: newRole.id,
			});
		const updated = this.store?.ingest<RelayRole>(record);
		if (!updated) {
			throw new Error("Failed to update relay role");
		}
		return updated;
	}

	async addFolderRole(
		folder: RemoteFolder,
		grant: FolderRoleGrant,
	): Promise<FolderRole> {
		if (!this.pb) throw new Error("Failed to add folder role");
		this.requireUserPermission(["folder", "manage_users"], folder, "You cannot manage this folder's users.");
		const role = this.getFolderRoleOptions(folder.relayId, grant.user).find(
			(item) => item.name === grant.role,
		);
		if (!folder.private || !role) {
			throw new Error("This folder role is not available for the user's relay access.");
		}
		const record = await this.pb
			.collection("shared_folder_roles")
			.create<FolderRoleDAO>({
				user: grant.user,
				role: role.id,
				shared_folder: folder.id,
			});
		const folderRole = this.store?.ingest<FolderRole>(record);
		if (!folderRole) {
			throw new Error("Failed to add folder role");
		}
		return folderRole;
	}

	async removeFolderRole(folderRole: FolderRole): Promise<void> {
		if (!this.pb) throw new Error("Failed to remove folder role");
		if (folderRole.userId !== this.user?.id) {
			this.requireUserPermission(["folder", "manage_users"], folderRole.sharedFolder, "You cannot manage this folder's users.");
		}
		await this.pb.collection("shared_folder_roles").delete(folderRole.id);
	}

	async updateFolderRole(
		folderRole: FolderRole,
		roleName: Role,
	): Promise<FolderRole> {
		if (!this.pb) throw new Error("Failed to update folder role");
		const folder = folderRole.sharedFolder;
		this.requireUserPermission(["folder", "manage_users"], folder, "You cannot manage this folder's users.");
		const newRole = this.getFolderRoleOptions(folder.relayId, folderRole.userId).find(
			(role) => role.name === roleName,
		);
		if (!folder.private || !newRole) {
			throw new Error("This folder role is not available for the user's relay access.");
		}
		const record = await this.pb
			.collection("shared_folder_roles")
			.update<FolderRoleDAO>(folderRole.id, {
				role: newRole.id,
			});
		const updated = this.store?.ingest<FolderRole>(record);
		if (!updated) {
			throw new Error("Failed to update folder role");
		}
		return updated;
	}

	async updateFolderPrivacy(
		folder: RemoteFolder,
		isPrivate: boolean,
	): Promise<RemoteFolder> {
		if (!this.pb) throw new Error("Failed to update folder privacy");
		this.requireUserPermission(["folder", "rename"], folder, "You cannot change this shared folder's settings.");
		const record = await this.pb
			.collection("shared_folders")
			.update<RemoteFolderDAO>(folder.id, {
				private: isPrivate,
			});
		const updated = this.store?.ingest<RemoteFolder>(record);
		if (!updated) {
			throw new Error("Failed to update folder privacy");
		}
		return updated;
	}

	async updateRemoteFolder(
		folder: RemoteSharedFolder,
		updates: Partial<{ name: string; private: boolean }>,
	): Promise<RemoteSharedFolder> {
		if (!this.pb) throw new Error("Failed to update folder");
		this.requireUserPermission(["folder", "rename"], folder, "You cannot change this shared folder's settings.");
		const record = await this.pb
			.collection("shared_folders")
			.update<RemoteFolderDAO>(folder.id, updates);
		const updated = this.store?.ingest<RemoteFolder>(record);
		if (!updated) {
			throw new Error("Failed to update folder");
		}
		return updated;
	}

	private requireUserPermission(
		permission: Permission,
		resource: Relay | RemoteSharedFolder,
		message: string,
	): void {
		if (!this.user || !this.policyManager?.isAllowed({
			principal: this.user.id,
			action: permission[1],
			resource: [permission[0], resource.id],
		}).allowed) {
			throw new Error(message);
		}
	}

	/**
	 * Reactive permission check with explicit principal - returns observable that updates when permissions change
	 * @param principal - User ID to check permissions for
	 * @param permission - Permission in format [resource, action] (e.g., ["relay", "manage"], ["folder", "delete"])
	 * @param resource - The resource object (Relay or RemoteSharedFolder)
	 * @param context - Optional context (e.g., { fileSize: 1024 })
	 */
	can(
		principal: string,
		permission: Permission,
		resource: Relay | RemoteSharedFolder | RelaySubscription,
		context?: Record<string, unknown>,
	): ObservablePermission {
		if (!this.policyManager) {
			// Return a static false observable for missing policy manager
			return new ObservablePermission(() => false, []);
		}

		const [resourceType] = permission;
		const resourcePointer = [resourceType, resource.id] as Resource;

		return this.policyManager.can(
			principal,
			permission,
			resourcePointer,
			context,
		);
	}

	/**
	 * Convenience method: Check permissions for the current user
	 * @param permission - Permission in format [resource, action] (e.g., ["relay", "manage"], ["folder", "delete"])
	 * @param resource - The resource object (Relay or RemoteSharedFolder)
	 * @param context - Optional context (e.g., { fileSize: 1024 })
	 */
	userCan(
		permission: Permission,
		resource: Relay | RemoteSharedFolder | RelaySubscription,
		context?: Record<string, unknown>,
	): ObservablePermission {
		if (!this.user) {
			// Return a static false observable for missing user
			return new ObservablePermission(() => false, []);
		}

		return this.can(this.user.id, permission, resource, context);
	}

	destroy(): void {
		this.destroyed = true;
		this.clearRemoteAccessRefreshTimer();
		this.invalidateRegistration();
		this._offLoginManager?.();
		this._offLoginManager = null as unknown as typeof this._offLoginManager;
		this._offFeatureFlags?.();
		this._offFeatureFlags = null as unknown as typeof this._offFeatureFlags;
		this._offFolderRoles?.();
		this._offFolderRoles = undefined;
		this.pendingCreatorGrants.clear();
		this.pb?.cancelAllRequests();
		void this.pb?.realtime?.unsubscribe();
		this.loginManager = null as unknown as typeof this.loginManager;
		this.store?.destroy();
		this.pb = null;
		this.authUser = null;
		this.store = null as unknown as typeof this.store;
		this.policyManager = undefined;
	}
}
