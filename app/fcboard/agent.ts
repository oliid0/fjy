/** Keep model context semantic: raw stroke samples and image data are supplied separately. */
export const agentContext = (value: unknown) =>
  JSON.stringify(value, (key, item) => {
    if (key === "html") {
      return "[Interactive lesson document]";
    }
    if (typeof item === "string") {
      return item.startsWith("data:image/") ? "[Image]" : item.slice(0, 12000);
    }
    if (key === "points" && Array.isArray(item)) {
      return {
        count: item.length,
        first: item[0],
        last: item[item.length - 1],
      };
    }
    if (key === "ink" && Array.isArray(item)) {
      return item.slice(-300).map((stroke) => ({
        id: stroke.id,
        text: stroke.text,
        color: stroke.color,
        width: stroke.width,
        anchor: stroke.anchor || stroke.points?.[0],
        widget: stroke.widget?.id,
        insertion: stroke.insertion?.id,
        resource: stroke.resource
          ? { id: stroke.resource.id, title: stroke.resource.title }
          : undefined,
      }));
    }
    return item;
  });
