// Only the rows the mappers need: the reader's own favorite/follow row, plus a favorites count.
const onlyReader = (id?: number) => (id ? { where: { id }, select: { id: true } } : false);

export const articleInclude = (id?: number) => ({
  tagList: {
    select: {
      name: true,
    },
  },
  author: {
    select: {
      username: true,
      bio: true,
      image: true,
      followedBy: onlyReader(id),
    },
  },
  favoritedBy: onlyReader(id),
  _count: {
    select: {
      favoritedBy: true,
    },
  },
});
