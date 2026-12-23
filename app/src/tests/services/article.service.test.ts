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
      slug: 's',
      title: 't',
      description: 'd',
      body: 'b',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      tagList: [{ name: 'tag16' }],
      favoritedBy: [{ id: 1 }, { id: 2 }],
      author: { username: 'u', bio: null, image: null, followedBy: [{ id: 2 }] },
    };

    const includeArg = (mock: jest.Mock) => mock.mock.calls[0][0].include;

    test('getArticles has no _count aggregate and selects ids only', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([article]);

      const result = await getArticles({ tag: 'tag16', limit: '10' }, 2);

      const include = includeArg(prismaMock.article.findMany as any);
      expect(include._count).toBeUndefined();
      expect(include.favoritedBy).toEqual({ select: { id: true } });
      expect(include.author.select.followedBy).toEqual({ select: { id: true } });
      expect(result.articles[0].favoritesCount).toBe(2);
      expect(result.articles[0].favorited).toBe(true);
      expect(result.articles[0].author.following).toBe(true);
    });

    test('getFeed has no _count aggregate and selects ids only', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([article]);

      const result = await getFeed(0, 10, 1);

      const include = includeArg(prismaMock.article.findMany as any);
      expect(include._count).toBeUndefined();
      expect(result.articles[0].favoritesCount).toBe(2);
      expect(result.articles[0].favorited).toBe(true);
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
