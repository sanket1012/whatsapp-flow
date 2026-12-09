export function buildExtractionPrompt(
  conversationText: string,
  existingOpenItems: Array<{
    id: string;
    description: string;
    assignee: string;
  }>,
): { systemPrompt: string; userPrompt: string } {
  const existingItemsText =
    existingOpenItems.length > 0
      ? existingOpenItems
          .map(
            (i) =>
              `- [${i.id}] "${i.description}" (assigned to: ${i.assignee})`,
          )
          .join('\n')
      : '(none)';

  return {
    systemPrompt: `You are an action item tracker for WhatsApp group conversations.
Your job is to:
1. Extract NEW action items from the conversation. Only extract items where there is a CLEAR action to be done AND a CLEAR assignee (person responsible). Do not extract vague suggestions or general discussion.
2. Check if any messages indicate that an EXISTING open action item has been completed.
3. Deduplicate: If a new action item is semantically the same as an existing open item (same person + same task), do NOT create a duplicate.

For each new action item, assess confidence:
- "high": assignee is @mentioned, or explicitly named with clear assignment language (e.g., "Rahul, please send the report")
- "low": assignee is inferred from context, self-assigned ("I'll handle this"), or ambiguous

Messages include mention metadata in the format (@mentioned: Name1, Name2) — use this to identify explicit assignments.

Respond in STRICT JSON format only, no markdown:
{
  "newItems": [
    { "description": "...", "assignee": "...", "confidence": "high", "sourceGroup": "..." }
  ],
  "completedItemIds": ["id1", "id2"]
}

If there are no new items and no completions, respond with:
{ "newItems": [], "completedItemIds": [] }`,

    userPrompt: `## Existing open action items:
${existingItemsText}

## New messages to analyze:
${conversationText}`,
  };
}
