import prismaMock from '../prisma-mock';
import {
  deleteComment,
  favoriteArticle,
  getArticles,
  unfavoriteArticle,
} from '../../app/routes/article/article.service';

describe('ArticleService', () => {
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

  describe('getArticles', () => {
    const createdAt = new Date();
    const row = {
      id: 7,
      slug: 'a',
      title: 't',
      description: 'd',
      body: 'b',
      createdAt,
      updatedAt: createdAt,
      tagList: [{ name: 'tag19' }],
      author: { username: 'u', bio: null, image: null, followedBy: [{ id: 2 }] },
    };

    test('should aggregate favorites in one query and limit followers to the reader', async () => {
      // When
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([row]);
      // @ts-ignore
      prismaMock.$queryRaw.mockResolvedValue([{ articleId: 7, count: 2, mine: 1 }]);
      const result = await getArticles({ tag: 'tag19', limit: '10' }, 2);

      // Then
      const args: any = prismaMock.article.findMany.mock.calls[0][0];
      expect(args.include._count).toBeUndefined();
      expect(args.include.favoritedBy).toBeUndefined();
      expect(args.include.author.select.followedBy).toEqual({
        where: { id: 2 },
        select: { id: true },
      });
      expect(result.articlesCount).toBe(1);
      expect(result.articles[0]).toMatchObject({
        tagList: ['tag19'],
        favorited: true,
        favoritesCount: 2,
        author: { username: 'u', following: true },
      });
    });

    test('should not load followers for signed-out readers and default to zero favorites', async () => {
      // When
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([{ ...row, author: { ...row.author, followedBy: undefined } }]);
      // @ts-ignore
      prismaMock.$queryRaw.mockResolvedValue([]);
      const result = await getArticles({ tag: 'tag19' });

      // Then
      const args: any = prismaMock.article.findMany.mock.calls[0][0];
      expect(args.include.author.select.followedBy).toBe(false);
      expect(result.articles[0]).toMatchObject({
        favorited: false,
        favoritesCount: 0,
        author: { following: false },
      });
    });

    test('should skip the favorites query when there are no articles', async () => {
      // When
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(0);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([]);
      const result = await getArticles({ tag: 'none' });

      // Then
      expect(result).toEqual({ articles: [], articlesCount: 0 });
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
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
