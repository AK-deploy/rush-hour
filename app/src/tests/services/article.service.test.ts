import prismaMock from '../prisma-mock';
import {
  deleteComment,
  favoriteArticle,
  getArticles,
  getFeed,
  unfavoriteArticle,
} from '../../app/routes/article/article.service';

describe('ArticleService', () => {
  describe('article lists', () => {
    const row = {
      slug: 's',
      title: 't',
      description: 'd',
      body: 'b',
      tagList: [{ name: 'x' }],
      createdAt: new Date(0),
      updatedAt: new Date(0),
      favoritedBy: [{ id: 7 }, { id: 8 }],
      author: { username: 'a', bio: null, image: null, followedBy: [{ id: 7 }] },
    };

    const expectLeanInclude = (call: any) => {
      const { include } = call;
      expect(include._count).toBeUndefined();
      expect(include.favoritedBy).toEqual({ select: { id: true } });
      expect(include.author.select.followedBy).toEqual({ select: { id: true } });
    };

    test('getArticles selects only ids and no relation count', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([row]);

      const result = await getArticles({ limit: '10', offset: '0' }, 7);

      expectLeanInclude(prismaMock.article.findMany.mock.calls[0][0]);
      expect(result.articlesCount).toBe(1);
      expect(result.articles[0].favorited).toBe(true);
      expect(result.articles[0].favoritesCount).toBe(2);
      expect(result.articles[0].author.following).toBe(true);
    });

    test('getFeed selects only ids and no relation count', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([row]);

      const result = await getFeed(0, 10, 9);

      expectLeanInclude(prismaMock.article.findMany.mock.calls[0][0]);
      expect(result.articles[0].favorited).toBe(false);
      expect(result.articles[0].favoritesCount).toBe(2);
      expect(result.articles[0].author.following).toBe(false);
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
