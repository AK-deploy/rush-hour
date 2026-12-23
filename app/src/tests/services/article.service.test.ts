import prismaMock from '../prisma-mock';
import {
  getArticle,
  deleteComment,
  favoriteArticle,
  unfavoriteArticle,
} from '../../app/routes/article/article.service';

describe('ArticleService', () => {
  describe('getArticle', () => {
    const row = {
      slug: 's',
      title: 't',
      description: 'd',
      body: 'b',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      tagList: [{ name: 'x' }],
      author: { username: 'a', bio: null, image: null, followedBy: [{ id: 7 }] },
      favoritedBy: [{ id: 7 }],
      _count: { favoritedBy: 12 },
    };

    test('loads only the reader rows and counts favorites', async () => {
      // @ts-ignore
      prismaMock.article.findUnique.mockResolvedValue(row);

      const result = await getArticle('s', 7);

      const args: any = prismaMock.article.findUnique.mock.calls[0][0];
      const reader = { where: { id: 7 }, select: { id: true } };
      expect(args.include.favoritedBy).toEqual(reader);
      expect(args.include.author.select.followedBy).toEqual(reader);
      expect(result.favorited).toBe(true);
      expect(result.favoritesCount).toBe(12);
      expect(result.author.following).toBe(true);
    });

    test('skips favorite and follower rows for signed-out readers', async () => {
      const signedOutRow: any = {
        ...row,
        author: { ...row.author, followedBy: undefined },
        favoritedBy: undefined,
      };
      prismaMock.article.findUnique.mockResolvedValue(signedOutRow);

      const result = await getArticle('s');

      const args: any = prismaMock.article.findUnique.mock.calls[0][0];
      expect(args.include.favoritedBy).toBe(false);
      expect(args.include.author.select.followedBy).toBe(false);
      expect(result.favorited).toBe(false);
      expect(result.favoritesCount).toBe(12);
      expect(result.author.following).toBe(false);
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
