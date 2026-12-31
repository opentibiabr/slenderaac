export type GuildMembership = {
	name: string;
	rank: string;
	nick: string | null;
};

// Levels a rank may have, as offered by the rank form. Owner rights (level 4)
// come from owning the guild, never from a rank.
export const GUILD_RANK_LEVELS = [1, 2, 3];
export const GUILD_LEADER_LEVEL = 3;
export const GUILD_OWNER_LEVEL = 4;

// An account may always take out its own characters. Removing another account's
// character needs a leader, of a higher rank than the removed one. The owner
// cannot be removed: ownership must be passed on or the guild disbanded.
export function canRemoveGuildMember({
	actorLevel,
	targetLevel,
	ownCharacter,
	targetIsOwner,
}: {
	actorLevel: number;
	targetLevel: number;
	ownCharacter: boolean;
	targetIsOwner: boolean;
}) {
	if (targetIsOwner) return false;
	if (ownCharacter) return true;
	return (
		actorLevel >= GUILD_OWNER_LEVEL ||
		(actorLevel >= GUILD_LEADER_LEVEL && actorLevel > targetLevel)
	);
}
