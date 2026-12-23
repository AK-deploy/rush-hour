import prismaMock from '../prisma-mock';
import {
  deleteComment,
  getCommentsByArticle,
  favoriteArticle,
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

  describe('getCommentsByArticle', () => {
    const date = new Date();
    const makeComment = (
      id: number,
      authorId: number,
      demo: boolean,
      followedBy: any[]
    ) => ({
      id,
      createdAt: date,
      updatedAt: date,
      body: 'hello',
      author: {
        id: authorId,
        demo,
        username: 'a',
        bio: null,
        image: null,
        followedBy,
      },
    });
    const comments = [
      makeComment(1, 10, true, [{ id: 7 }]),
      makeComment(2, 11, false, []),
      makeComment(3, 7, false, []),
    ];

    beforeEach(() => {
      // @ts-ignore
      prismaMock.article.findUnique.mockResolvedValue({ id: 5 });
      // @ts-ignore
      prismaMock.comment.findMany.mockResolvedValue(comments);
    });

    test('should load comments by article id with only the reader follow row', async () => {
      const result: any = await getCommentsByArticle('slug', 7);

      expect(result.map((c: any) => c.id)).toEqual([1, 3]);
      expect(result[0]).toEqual({
        id: 1,
        createdAt: date,
        updatedAt: date,
        body: 'hello',
        author: { username: 'a', bio: null, image: null, following: true },
      });
      expect(result[1].author.following).toBe(false);
      const args: any = prismaMock.comment.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ articleId: 5 });
      expect(args.select.author.select.followedBy).toEqual({
        where: { id: 7 },
        select: { id: true },
      });
    });

    test('should show only demo comments and skip follows for signed-out readers', async () => {
      const result: any = await getCommentsByArticle('slug');

      expect(result.map((c: any) => c.id)).toEqual([1]);
      expect(result[0].author.following).toBe(false);
      const args: any = prismaMock.comment.findMany.mock.calls[0][0];
      expect(args.select.author.select.followedBy).toBe(false);
    });

    test('should return undefined when the article does not exist', async () => {
      prismaMock.article.findUnique.mockResolvedValue(null);

      await expect(getCommentsByArticle('missing')).resolves.toBeUndefined();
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
      await expect(
        favoriteArticle(slug, mockedUserResponse.id)
      ).resolves.toHaveProperty('favoritesCount');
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
      await expect(
        unfavoriteArticle(slug, mockedUserResponse.id)
      ).resolves.toHaveProperty('favoritesCount');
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
