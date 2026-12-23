import authorMapper from './author.mapper';

export type FavoriteStats = { count: number; favorited: boolean };

const articleMapper = (article: any, id?: number, stats?: FavoriteStats) => ({
  slug: article.slug,
  title: article.title,
  description: article.description,
  body: article.body,
  tagList: article.tagList.map((tag: any) => tag.name),
  createdAt: article.createdAt,
  updatedAt: article.updatedAt,
  favorited: stats ? stats.favorited : article.favoritedBy.some((item: any) => item.id === id),
  favoritesCount: stats ? stats.count : article.favoritedBy.length,
  author: authorMapper(article.author, id),
});

export default articleMapper;
