import prismaMock from '../prisma-mock';
import {
  buildListInclude,
  deleteComment,
  getArticles,
  favoriteArticle,
  unfavoriteArticle,
} from '../../app/routes/article/article.service';

describe('ArticleService', () => {
  describe('getArticles', () => {
    const row = (favoritedBy: any[], count: number) => ({
      slug: 's',
      title: 't',
      description: 'd',
      body: 'b',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      tagList: [{ name: 'x' }],
      favoritedBy,
      _count: { favoritedBy: count },
      author: { username: 'a', bio: null, image: null, followedBy: [{ id: 7 }] },
    });

    test('only loads the viewer rows of favoritedBy and followedBy when signed in', () => {
      const include: any = buildListInclude(7);

      expect(include.favoritedBy).toEqual({ where: { id: 7 }, select: { id: true } });
      expect(include.author.select.followedBy).toEqual({ where: { id: 7 }, select: { id: true } });
      expect(include._count).toEqual({ select: { favoritedBy: true } });
    });

    test('does not load favoritedBy or followedBy when signed out', () => {
      const include: any = buildListInclude(undefined);

      expect(include.favoritedBy).toBe(false);
      expect(include.author.select.followedBy).toBe(false);
    });

    test('takes favoritesCount from the count and favorited from the viewer row', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([row([{ id: 7 }], 42)]);

      const result: any = await getArticles({ favorited: 'bob' }, 7);

      expect(result.articlesCount).toBe(1);
      expect(result.articles[0].favoritesCount).toBe(42);
      expect(result.articles[0].favorited).toBe(true);
      expect(result.articles[0].author.following).toBe(true);
    });

    test('signed-out readers get favorited=false and following=false', async () => {
      // @ts-ignore
      prismaMock.article.count.mockResolvedValue(1);
      // @ts-ignore
      prismaMock.article.findMany.mockResolvedValue([row(undefined as any, 3)]);

      const result: any = await getArticles({ favorited: 'bob' });

      expect(result.articles[0].favoritesCount).toBe(3);
      expect(result.articles[0].favorited).toBe(false);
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
