import type { FieldDefinition } from './schemas/entity-type';
import type { GameDevFile, GameDevManifest, GameDevTypeInfo } from './gamedev-export';

/*
 * The engine helpers inside the game-dev export: a Unity loader and C# classes for each type, a
 * Godot 4 loader, a header of row structs for Unreal DataTables, and the README that explains
 * them. They are plain text written out with the export, and know the world's types and fields.
 */

// ---- Names and CSV -----------------------------------------------------------------------------

/** A C++ / C# friendly PascalCase name from a snake_case key. */
export const pascalCase = (key: string): string =>
  key
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('') || 'Item';

/** One CSV cell: quoted when it holds a comma, a quote or a line break. */
export function csvCell(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** An array the way Unreal's DataTable import reads it: `("a","b")`. */
export const unrealArray = (items: readonly string[]): string =>
  `(${items.map((item) => `"${item.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`;

/** The field types that fit in a DataTable row; the others are only in the JSON. */
const UNREAL_FIELD_TYPES = [
  'text',
  'long_text',
  'number',
  'date',
  'select',
  'multi_select',
  'boolean',
  'url',
  'palette',
] as const;

export const isUnrealField = (def: FieldDefinition): boolean =>
  (UNREAL_FIELD_TYPES as readonly string[]).includes(def.type);

const UNREAL_FIXED_COLUMNS = [
  'EntryId',
  'DisplayName',
  'Aliases',
  'Tags',
  'Summary',
  'StartDay',
  'StartText',
  'EndDay',
  'EndText',
  'BodyText',
];

/** The DataTable's property names for a type: the fixed ones, then one per plain field. */
export function unrealColumns(
  schema: readonly FieldDefinition[],
): { name: string; field?: FieldDefinition }[] {
  const used = new Set(UNREAL_FIXED_COLUMNS.map((name) => name.toLowerCase()));
  const columns: { name: string; field?: FieldDefinition }[] = UNREAL_FIXED_COLUMNS.map((name) => ({
    name,
  }));
  for (const field of schema.filter(isUnrealField)) {
    let name = pascalCase(field.key);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${pascalCase(field.key)}${n}`;
    used.add(name.toLowerCase());
    columns.push({ name, field });
  }
  return columns;
}

// ---- Unreal: row structs -----------------------------------------------------------------------

const unrealCppType = (def: FieldDefinition): string => {
  switch (def.type) {
    case 'number':
      return 'double';
    case 'boolean':
      return 'bool';
    case 'multi_select':
    case 'palette':
      return 'TArray<FString>';
    default:
      return 'FString';
  }
};

const FIXED_CPP_TYPES: Record<string, string> = {
  EntryId: 'FString',
  DisplayName: 'FString',
  Aliases: 'TArray<FString>',
  Tags: 'TArray<FString>',
  Summary: 'FString',
  StartDay: 'int32',
  StartText: 'FString',
  EndDay: 'int32',
  EndText: 'FString',
  BodyText: 'FString',
};

/** The USTRUCT of one type's DataTable row, matching its CSV column for column. */
export function unrealRowStruct(info: GameDevTypeInfo, schema: readonly FieldDefinition[]): string {
  const properties = unrealColumns(schema).map(({ name, field }) => {
    const type = field ? unrealCppType(field) : FIXED_CPP_TYPES[name]!;
    return `\tUPROPERTY(EditAnywhere, BlueprintReadWrite)\n\t${type} ${name};`;
  });
  const skipped = schema.filter((def) => !isUnrealField(def));
  const note = skipped.length
    ? `\t// Only in the JSON, not in the CSV: ${skipped.map((def) => def.key).join(', ')}\n`
    : '';
  return `// ${info.name} (${info.key}), imported from unreal/${info.key}.csv
USTRUCT(BlueprintType)
struct FAtlas${pascalCase(info.key)}Row : public FTableRowBase
{
\tGENERATED_BODY()

${properties.join('\n\n')}
${note}};`;
}

/** Every row struct in one header file. */
export function unrealHeader(
  types: readonly { info: GameDevTypeInfo; fields: readonly FieldDefinition[] }[],
): string {
  return `#pragma once

#include "CoreMinimal.h"
#include "Engine/DataTable.h"
#include "AtlasRows.generated.h"

// Row structs for the DataTable CSV files in unreal/. When you import a CSV, pick the struct with
// the same type name. Column names match the property names. Arrays are written as ("a","b").
// Empty cells keep the default value. Numbers are double; use float on Unreal 4.

${types.map(({ info, fields }) => unrealRowStruct(info, fields)).join('\n\n')}
`;
}

// ---- Unity -------------------------------------------------------------------------------------

const CSHARP_KEYWORDS = new Set(
  (
    'abstract as base bool break byte case catch char checked class const continue decimal default ' +
    'delegate do double else enum event explicit extern false finally fixed float for foreach goto ' +
    'if implicit in int interface internal is lock long namespace new null object operator out ' +
    'override params private protected public readonly ref return sbyte sealed short sizeof ' +
    'stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ' +
    'ushort using virtual void volatile while'
  ).split(' '),
);

const csharpType = (def: FieldDefinition): string | null => {
  switch (def.type) {
    case 'text':
    case 'long_text':
    case 'date':
    case 'select':
    case 'url':
      return 'string';
    case 'number':
      return 'double';
    case 'boolean':
      return 'bool';
    case 'multi_select':
    case 'palette':
      return 'string[]';
    default:
      return null;
  }
};

const UNITY_LOADER = `using System;
using System.IO;
using UnityEngine;

// Reads the Atlas & Ink game-dev export with Unity's JsonUtility.
//
// JsonUtility is fast and needs no package, but it has limits: it cannot read a top-level JSON
// array (ParseArray wraps it for you), it has no dictionaries (so the "fields" object of a record
// is read through the generated classes in AtlasTypes.cs, which hold the plain fields), and it
// reads a JSON null as 0 or an empty string. A date therefore comes with its text: when
// startText is empty, the entry has no start date. Fields it cannot hold (abilities, questions,
// wares, stat blocks, encounters) are left out of the classes; read them with Newtonsoft JSON
// (package com.unity.nuget.newtonsoft-json) as shown in the README.
namespace AtlasInk
{
    [Serializable] public class AtlasBody { public string text; public string markdown; }

    [Serializable]
    public class AtlasDates
    {
        public string startLabel; public int startDay; public string startText;
        public string endLabel; public int endDay; public string endText;
    }

    [Serializable]
    public class AtlasLink
    {
        public string type;       // the relationship type's key, such as ally_of
        public string label;      // how this entry reads the link ("ally of")
        public string targetId;   // the id of the other entry
        public string direction;  // "outgoing" or "incoming"
        public string notes;
        public int validFromDay; public string validFromText;
        public int validToDay; public string validToText;
    }

    /// <summary>What every entry has. The generated classes in AtlasTypes.cs add "fields".</summary>
    [Serializable]
    public class AtlasEntry
    {
        public string id;
        public string name;
        public string type;
        public string visibility;
        public string[] aliases;
        public string summary;
        public string[] tags;
        public AtlasDates dates;
        public AtlasBody body;
        public AtlasLink[] links;
    }

    [Serializable] class ArrayWrapper<T> { public T[] items; }

    public static class AtlasLoader
    {
        /// <summary>Reads a JSON array such as types/character.json.</summary>
        public static T[] ParseArray<T>(string json)
        {
            var wrapper = JsonUtility.FromJson<ArrayWrapper<T>>("{\\"items\\":" + json + "}");
            return wrapper?.items ?? new T[0];
        }

        /// <summary>Reads the file of one type from the export folder on disk.</summary>
        public static T[] LoadType<T>(string exportFolder, string typeKey)
        {
            var path = Path.Combine(exportFolder, "types", typeKey + ".json");
            return ParseArray<T>(File.ReadAllText(path));
        }

        /// <summary>Reads a type with only the common parts of an entry.</summary>
        public static AtlasEntry[] LoadType(string exportFolder, string typeKey)
        {
            return LoadType<AtlasEntry>(exportFolder, typeKey);
        }

        /// <summary>
        /// Reads a type from a Resources folder, for example LoadFromResources&lt;CharacterRecord&gt;
        /// ("Atlas/types/character") when the export's types folder sits in Assets/Resources/Atlas.
        /// </summary>
        public static T[] LoadFromResources<T>(string resourcePath)
        {
            var asset = Resources.Load<TextAsset>(resourcePath);
            if (asset == null) throw new FileNotFoundException("No text asset at Resources/" + resourcePath);
            return ParseArray<T>(asset.text);
        }
    }
}
`;

/** One C# class pair (fields, record) for each type, in the shapes JsonUtility can read. */
function unityTypes(
  types: readonly { info: GameDevTypeInfo; fields: readonly FieldDefinition[] }[],
): string {
  const classes = types.map(({ info, fields }) => {
    const pascal = pascalCase(info.key);
    const used = new Set<string>();
    const lines: string[] = [];
    const skipped: string[] = [];
    for (const def of fields) {
      const type = csharpType(def);
      if (!type) {
        skipped.push(def.key);
        continue;
      }
      let name = CSHARP_KEYWORDS.has(def.key) ? `@${def.key}` : def.key;
      if (used.has(def.key)) name = `${def.key}_`;
      used.add(def.key);
      lines.push(`        public ${type} ${name};`);
    }
    const note = skipped.length
      ? `        // Not here (read them with Newtonsoft): ${skipped.join(', ')}\n`
      : '';
    return `    // ${info.name}: ${info.count} ${info.count === 1 ? 'entry' : 'entries'} in types/${info.key}.json
    [Serializable]
    public class ${pascal}Fields
    {
${lines.join('\n')}${lines.length ? '\n' : ''}${note}    }

    [Serializable]
    public class ${pascal}Record : AtlasEntry
    {
        public ${pascal}Fields fields;
    }`;
  });
  return `using System;

// Generated from this world's types. Use them like this:
//   var characters = AtlasInk.AtlasLoader.LoadType<AtlasInk.CharacterRecord>(folder, "character");
namespace AtlasInk
{
${classes.join('\n\n')}
}
`;
}

// ---- Godot -------------------------------------------------------------------------------------

const GODOT_RECORD = `class_name AtlasRecord
extends Resource
## One entry of the Atlas & Ink export as a Resource, so it shows in the inspector and can be saved
## as a .tres file. Make one with AtlasInk.to_resource(record).

@export var id: String
@export var name: String
@export var type: String
@export var visibility: String
@export var aliases: PackedStringArray
@export var summary: String
@export var tags: PackedStringArray
## Field values by field key, as the JSON has them (see schema/<type>.schema.json).
@export var fields: Dictionary
@export_multiline var body_text: String
@export_multiline var body_markdown: String
## The "dates" object: startLabel, startDay, startText, endLabel, endDay, endText.
@export var dates: Dictionary
## Each link is a Dictionary: type, label, targetId, direction, notes and the valid-from/to days.
@export var links: Array[Dictionary]
`;

const GODOT_LOADER = `class_name AtlasInk
extends RefCounted
## Loads the Atlas & Ink game-dev export in Godot 4.
##
## Copy the export folder into your project (for example res://atlas/) and use it like this:
##   var characters := AtlasInk.load_type("res://atlas", "character")   # Array of Dictionaries
##   var everything := AtlasInk.load_all("res://atlas")                  # type key -> Array
##   var by_id := AtlasInk.index_by_id(everything)                       # id -> Dictionary
##   var allies := AtlasInk.linked(characters[0], by_id, "ally_of")      # Array of Dictionaries
##   var resource := AtlasInk.to_resource(characters[0])                 # an AtlasRecord
## Godot's JSON reader gives every number as a float, so use int(value) for ids, days and counts.


## The manifest: world, audience, types and counts.
static func load_manifest(root: String) -> Dictionary:
	var parsed = _read_json(root.path_join("manifest.json"))
	return parsed if parsed is Dictionary else {}


## The records of one type, or an empty array when the file is missing or broken.
static func load_type(root: String, type_key: String) -> Array:
	var parsed = _read_json(root.path_join("types").path_join(type_key + ".json"))
	return parsed if parsed is Array else []


## Every type in the manifest: type key -> Array of records.
static func load_all(root: String) -> Dictionary:
	var result := {}
	for type_info in load_manifest(root).get("types", []):
		var key: String = type_info["key"]
		result[key] = load_type(root, key)
	return result


## Every record of every type by id.
static func index_by_id(records_by_type: Dictionary) -> Dictionary:
	var index := {}
	for records in records_by_type.values():
		for record in records:
			index[record["id"]] = record
	return index


## The records a record links to, optionally only for one relationship type key.
static func linked(record: Dictionary, index: Dictionary, link_type: String = "") -> Array:
	var found := []
	for link in record.get("links", []):
		if link_type != "" and link["type"] != link_type:
			continue
		if index.has(link["targetId"]):
			found.append(index[link["targetId"]])
	return found


## A record as an AtlasRecord resource.
static func to_resource(record: Dictionary) -> AtlasRecord:
	var resource := AtlasRecord.new()
	resource.id = record.get("id", "")
	resource.name = record.get("name", "")
	resource.type = record.get("type", "")
	resource.visibility = record.get("visibility", "")
	resource.aliases = PackedStringArray(record.get("aliases", []))
	resource.summary = record.get("summary", "")
	resource.tags = PackedStringArray(record.get("tags", []))
	resource.fields = record.get("fields", {})
	var body: Dictionary = record.get("body", {})
	resource.body_text = body.get("text", "")
	resource.body_markdown = body.get("markdown", "")
	resource.dates = record.get("dates", {})
	resource.links.assign(record.get("links", []))
	return resource


static func _read_json(path: String) -> Variant:
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		push_error("Atlas export: cannot open %s" % path)
		return null
	var parsed = JSON.parse_string(file.get_as_text())
	if parsed == null:
		push_error("Atlas export: %s is not valid JSON" % path)
	return parsed
`;

// ---- The README --------------------------------------------------------------------------------

const AUDIENCE_NOTE: Record<string, string> = {
  gm: 'This is the GM copy: it holds everything, GM-only fields, hidden entries and secret blocks included (secret blocks are labelled "[Secret]" in the text and "Secret" in the Markdown). Do not ship it in a game players can unpack.',
  player:
    'This copy holds only what players can see: no hidden entries, GM-only fields or secret blocks.',
  reader:
    'This copy holds only what readers can see: no hidden entries, GM-only fields or secret blocks.',
  public:
    'This copy holds only what the public can see: no hidden entries, GM-only fields or secret blocks.',
};

function readme(
  manifest: GameDevManifest,
  types: readonly { info: GameDevTypeInfo; fields: readonly FieldDefinition[] }[],
): string {
  const rows = types
    .map(({ info }) => `| ${info.name} | \`${info.key}\` | ${info.count} | \`${info.file}\` |`)
    .join('\n');
  const first = types[0]?.info.key ?? 'character';
  const firstPascal = pascalCase(first);
  return `# ${manifest.world.name}: game-dev export

Made by Atlas & Ink on ${manifest.exportedAt.slice(0, 10)}, format \`${manifest.format}\` version ${manifest.formatVersion}.

${AUDIENCE_NOTE[manifest.audience]}

## What is in this zip

| Type | Key | Entries | File |
| --- | --- | --- | --- |
${rows || '| (no types) | | | |'}

- \`types/<key>.json\`: one array of records for each type.
- \`schema/<key>.schema.json\`: a JSON Schema (draft 2020-12) for that file, built from the type's fields.
- \`relationships.json\`: every link between entries, with the relationship types.
- \`calendar.json\`: the world's calendar (months, weekdays, leap rules, eras and moons).
- \`manifest.json\`: the world, the time of the export, the audience, the types and the counts.
- \`unity/\`, \`godot/\`, \`unreal/\`: helpers for each engine, explained below.

## A record

\`\`\`jsonc
{
  "id": "…",                // stable: it never changes when you rename or edit the entry
  "name": "…", "type": "${first}", "visibility": "public",
  "aliases": ["…"], "summary": "…", "tags": ["tag name"],
  "dates": { "startLabel": "Born", "startDay": 1204, "startText": "3 Frostfall, 342 TA",
             "endLabel": "Died", "endDay": null, "endText": "" },
  "fields": { "<field key>": "value" },
  "body": { "text": "plain text", "markdown": "Markdown" },
  "links": [ { "type": "ally_of", "label": "ally of", "targetId": "…", "direction": "outgoing", … } ]
}
\`\`\`

- **Fields** are by field key, in plain forms: numbers are numbers, yes/no is true or false, a single choice is a string, a multiple choice or a colour palette is an array of strings. Abilities, questions, wares, labelled links and stat blocks are objects and arrays. A field with no value is left out. A date field holds the text the author wrote ("3rd of Frostfall"), since the app keeps it as free text.
- **Dates** (an entry's start and end, and when a link holds) are day numbers of the world's calendar, with the same day written out in the matching Text field. Day numbers count from the first day of year 0 and can be negative; \`calendar.json\` says how they turn into years, months and days. A day of null (and empty text) means no date.
- **Links** are listed on both entries: \`outgoing\` on the entry the link starts from, \`incoming\` on the other, with the label read from that side. \`targetId\` is the other entry's \`id\`.
- **Body** is the entry's text without formatting, and as Markdown. An embedded map or timeline is left out.

## Unity

Copy \`unity/AtlasInk.cs\` and \`unity/AtlasTypes.cs\` into your project's Assets, and the \`types\` folder somewhere you can read it (for example \`Assets/Resources/Atlas/types\`, or StreamingAssets).

\`\`\`csharp
var characters = AtlasInk.AtlasLoader.LoadFromResources<AtlasInk.${firstPascal}Record>("Atlas/types/${first}");
foreach (var entry in characters) Debug.Log(entry.name + ": " + entry.summary);
\`\`\`

**JsonUtility's limits.** The classes are shaped for Unity's built-in \`JsonUtility\`: no dictionaries, no top-level arrays (the loader wraps them), plain arrays and classes only. So \`AtlasTypes.cs\` holds the fields that are text, numbers, yes/no, choices and lists of strings. JsonUtility also reads a JSON null as 0 or an empty string, so check a date's Text field to know if it is set. The list fields (abilities, questions, wares, stat blocks, encounters) are not in the classes.

**Newtonsoft as the alternative.** Add the package \`com.unity.nuget.newtonsoft-json\` (Package Manager, "Add package by name") to read everything, nulls included:

\`\`\`csharp
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
var records = JsonConvert.DeserializeObject<List<JObject>>(File.ReadAllText(path));
var fields = (JObject)records[0]["fields"];
double? ac = (double?)fields["stat_block"]?["ac"];
\`\`\`

## Godot 4

Copy \`godot/atlas_ink.gd\` and \`godot/atlas_record.gd\` into your project (Godot 4.2 or newer), and this folder to (say) \`res://atlas/\`.

\`\`\`gdscript
var everything := AtlasInk.load_all("res://atlas")
var by_id := AtlasInk.index_by_id(everything)
for record in everything.get("${first}", []):
    print(record["name"], ": ", record["summary"])
\`\`\`

Records are Dictionaries as the JSON has them. \`AtlasInk.to_resource(record)\` makes an \`AtlasRecord\` resource instead, which shows in the inspector and saves as a .tres. Godot reads every JSON number as a float; wrap ids and day numbers in \`int()\`.

## Unreal Engine

Each type has a CSV in \`unreal/\` for a DataTable, and \`unreal/AtlasRows.h\` holds the matching row structs (also below). Copy the header into your module (it needs the usual \`AtlasRows.generated.h\` build), then in the Content Browser choose Import, pick a CSV, and choose the struct with the type's name (for example \`FAtlas${firstPascal}Row\`).

The CSV has a RowName column (the entry's name and the start of its id), then the columns of the struct. Arrays are written as \`("a","b")\`, empty cells keep the default, and the body text keeps its line breaks inside quotes. Only plain fields are in the CSV; abilities, questions, wares, labelled links, stat blocks and encounters, and the links between entries, are in the JSON.

\`\`\`cpp
${types.map(({ info, fields }) => unrealRowStruct(info, fields)).join('\n\n') || '// (no types)'}
\`\`\`

## Notes

- The files are made from the world as it was at the export time; export again to refresh them.
- The Unity, Godot and Unreal helpers were written against the engines' documented APIs, not tried in an engine.
`;
}

/** The engine helper files and the README, for the types of an export. */
export function buildGameDevHelpers(
  manifest: GameDevManifest,
  types: readonly { info: GameDevTypeInfo; fields: readonly FieldDefinition[] }[],
): GameDevFile[] {
  return [
    { path: 'README.md', content: readme(manifest, types) },
    { path: 'unity/AtlasInk.cs', content: UNITY_LOADER },
    { path: 'unity/AtlasTypes.cs', content: unityTypes(types) },
    { path: 'godot/atlas_ink.gd', content: GODOT_LOADER },
    { path: 'godot/atlas_record.gd', content: GODOT_RECORD },
    { path: 'unreal/AtlasRows.h', content: unrealHeader(types) },
  ];
}
