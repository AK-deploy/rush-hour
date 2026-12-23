import prismaMock from '../prisma-mock';
import {
  deleteComment,
  favoriteArticle,
  getArticles,
  getFeed,
  unfavoriteArticle,
} from '../../app/routes/article/article.service';

describe('ArticleService', () => {
  describe('article lists read only what they map', () => {
    const article = {
      id: 7,
      slug: 's',
      title: 't',
      description: 'd',
      body: 'b',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      tagList: [{ name: 'tag16' }],
      favoritedBy: [{ id: 2 }],
      author: { username: 'u', bio: null, image: null, followedBy: [{ id: 2 }] },
    };

    const includeArg = (mock: any) => mock.mock.calls[0][0].include;

    const arrange = () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([article]);
      // @ts-ignore
      prismaMock.$queryRaw.mockResolvedValue([{ article: 7, total: BigInt(5) }]);
    };

    test('getArticles filters relations to the reader and counts favorites separately', async () => {
      arrange();

      const result = await getArticles({ tag: 'tag16', limit: '10' }, 2);

      const include = includeArg(prismaMock.article.findMany);
      expect(include._count).toBeUndefined();
      expect(include.favoritedBy).toEqual({ where: { id: 2 }, select: { id: true } });
      expect(include.author.select.followedBy).toEqual({ where: { id: 2 }, select: { id: true } });
      expect(result.articles[0].favoritesCount).toBe(5);
      expect(result.articles[0].favorited).toBe(true);
      expect(result.articles[0].author.following).toBe(true);
    });

    test('getArticles for a signed-out reader loads no favoritedBy rows', async () => {
      arrange();

      const result = await getArticles({ tag: 'tag16' });

      const include = includeArg(prismaMock.article.findMany);
      expect(include.favoritedBy).toBe(false);
      expect(include.author.select.followedBy).toBe(false);
      expect(result.articles[0].favoritesCount).toBe(5);
      expect(result.articles[0].favorited).toBe(false);
      expect(result.articles[0].author.following).toBe(false);
    });

    test('articles nobody favorited get a count of 0', async () => {
      arrange();
      // @ts-ignore
      prismaMock.$queryRaw.mockResolvedValue([]);

      const result = await getFeed(0, 10, 2);

      expect(result.articles[0].favoritesCount).toBe(0);
    });
  });

  describe('deleteComment', () => {
    test('should throw an error ', () => {
      // Given
      const id = 123;
      const idUser = 456;

      // When
      // @ts-ignore
      prismaMock.comment.findFirst.mockResolvedValue(null);

      // Then
      expect(deleteComment(id, idUser)).rejects.toThrowError();
    });
  });

  describe('favoriteArticle', () => {
    test('should return the favorited article', async () => {
      // Given
      const slug = 'How-to-train-your-dragon';
      const username = 'RealWorld';

      const mockedUserResponse = {
        id: 123,
        username: 'RealWorld',
        email: 'realworld@me',
        password: '1234',
        bio: null,
        image: null,
        token: '',
        demo: false,
      };

      const mockedArticleResponse = {
        id: 123,
        slug: 'How-to-train-your-dragon',
        title: 'How to train your dragon',
        description: '',
        body: '',
        createdAt: new Date(),
        updatedAt: new Date(),
        authorId: 456,
        tagList: [],
        favoritedBy: [],
        author: {
          username: 'RealWorld',
          bio: null,
          image: null,
          followedBy: [],
        },
      };

      // When
      // @ts-ignore
      prismaMock.user.findUnique.mockResolvedValue(mockedUserResponse);
      // @ts-ignore
      prismaMock.article.update.mockResolvedValue(mockedArticleResponse);

      // Then
      await expect(favoriteArticle(slug, mockedUserResponse.id)).resolves.toHaveProperty(
        'favoritesCount',
      );
    });

    test('should throw an error if no user is found', async () => {
      // Given
      const id = 123;
      const slug = 'how-to-train-your-dragon';
      const username = 'RealWorld';

      // When
      prismaMock.user.findUnique.mockResolvedValue(null);

      // Then
      await expect(favoriteArticle(slug, id)).rejects.toThrowError();
    });
  });
  describe('unfavoriteArticle', () => {
    test('should return the unfavorited article', async () => {
      // Given
      const slug = 'How-to-train-your-dragon';
      const username = 'RealWorld';

      const mockedUserResponse = {
        id: 123,
        username: 'RealWorld',
        email: 'realworld@me',
        password: '1234',
        bio: null,
        image: null,
        token: '',
        demo: false,
      };

      const mockedArticleResponse = {
        id: 123,
        slug: 'How-to-train-your-dragon',
        title: 'How to train your dragon',
        description: '',
        body: '',
        createdAt: new Date(),
        updatedAt: new Date(),
        authorId: 456,
        tagList: [],
        favoritedBy: [],
        author: {
          username: 'RealWorld',
          bio: null,
          image: null,
          followedBy: [],
        },
      };

      // When
      prismaMock.user.findUnique.mockResolvedValue(mockedUserResponse);
      prismaMock.article.update.mockResolvedValue(mockedArticleResponse);

      // Then
      await expect(unfavoriteArticle(slug, mockedUserResponse.id)).resolves.toHaveProperty(
        'favoritesCount',
      );
    });

    test('should throw an error if no user is found', async () => {
      // Given
      const id = 123;
      const slug = 'how-to-train-your-dragon';
      const username = 'RealWorld';

      // When
      prismaMock.user.findUnique.mockResolvedValue(null);

      // Then
      await expect(unfavoriteArticle(slug, id)).rejects.toThrowError();
    });
  });
});
