let open = false;

/**
 * Whether a list of people to mention is showing. A dialog around the box checks this so Escape
 * closes the list first and the dialog only on the next press.
 */
export const isMentionPickerOpen = () => open;
export const setMentionPickerOpen = (value: boolean) => {
  open = value;
};
