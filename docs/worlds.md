# Several worlds

One website can serve several game worlds that share the same accounts. With one
world there is nothing to configure: leave `WORLDS_FILE` empty.

Each world is a Canary server with its own database, in the same database server.
The database of the main world has the accounts, and the others read them from
there. Create the worlds as the multiworld guide of the game server explains.

## Configure the website

1. Install the website on the database of the main world first, as in
   [Getting started](getting-started.md), and run its migrations. A new world
   copies the tables that exist when it is created, so create it after this step.
2. Write a JSON file with the other worlds. It is the `WORLDS_FILE` of the
   [login-server](https://github.com/opentibiabr/login-server), so the two can
   read the same file:

   ```json
   [
   	{
   		"id": 1,
   		"name": "Second World",
   		"ip": "127.0.0.1",
   		"port": 7272,
   		"location": "BRA",
   		"database": "canary_second",
   		"worldType": "no-pvp"
   	}
   ]
   ```

3. Set `WORLDS_FILE` in the environment of the website to the path of the file,
   and restart the website.

`id` is the `worldId` of the `config.lua` of that world, from 1 to 32. `name` is
its `serverName` and `worldType` its `worldType`. The main world is not in the
file: it keeps using `SERVER_NAME`, `SERVER_ADDRESS`, `SERVER_PORT` and
`PVP_TYPE`.

The id of a character must not repeat in another world: the website finds a
character of the account by it. The game server gives each additional world its own
range of ids when it creates the world, so there is nothing to do for this.

The database user of the website needs the same permissions in the database of
every world. In the main one it also needs `INSERT` and `UPDATE` in
`server_config`, where the website keeps the locks that stop two worlds from
taking the same name. An invalid file stops the website with the reason.

## What changes on the pages

- Highscores, guilds, online characters, houses and kill statistics show one
  world. The address chooses it, for example `/highscores?world=Second%20World`.
  Without `world`, it is the main one.
- The worlds page lists all of them.
- The header says the server is online when any world is. The status of a
  character or a guild follows the server of its world.
- The account page, the character search and the client login have the characters
  of every world. A character is created in the world chosen on the page.
- A character or a guild created on the website has a name that no other world
  uses. Rename the ones that already repeat, or the page of that name shows the
  one of the main world. The game server itself gives each new world a copy of the
  gods of the main one, with the same names. The actions of the account page
  change the character of the world that the page shows beside it.
- News, polls, shop, support, the library and the boosted creatures belong to the
  main world, and so does the short ranking beside the pages. The author of a
  news article is a character of the main world.
- The descriptions of the houses come from the imported data of the main world,
  so a world with another map shows its houses without the right details.

When the database of an additional world does not answer, lists leave it out and
the log says so. The pages of that world show an error until it returns, and no
character or guild can be created, because the name cannot be checked there.

## Update the website

`npm run migrate` changes only the database of the main world. When a migration
changes a table with data of characters, such as `players` or
`slender_player_settings`, run the same SQL in the database of each additional
world. A migration of accounts, news, payments or other pages needs nothing more.
